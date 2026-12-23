-- R5 additive presentation metadata. No activation, legacy DDL or ledger rewrite.
begin;
set local lock_timeout='5s';
do $$ begin
  if current_user<>'postgres' or to_regclass('public.referral_real_activity') is null
    or exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'R5 installed, commissions/payments disabled and empty treasury required'; end if;
end $$;
create table public.referral_real_activity_details (
  activity_id uuid primary key references public.referral_real_activity(id),
  market_name text check(length(market_name)<=500),
  gross_lamports bigint not null check(gross_lamports>0),
  platform_fee_lamports bigint not null check(platform_fee_lamports>=0),
  creator_fee_lamports bigint not null check(creator_fee_lamports>=0),
  verified_at timestamptz not null default clock_timestamp(),
  check(platform_fee_lamports=gross_lamports/100),
  constraint referral_details_creator_fee_exact check(creator_fee_lamports=trunc(gross_lamports::numeric*200/10000))
);
-- Integer fees use truncation, never rounded decimal financial calculations.
alter table public.referral_real_activity_details enable row level security;
revoke all on public.referral_real_activity_details from public,anon,authenticated,service_role,referral_attribution_verifier;
create trigger referral_details_immutable before update or delete on public.referral_real_activity_details for each row execute function public.referral_attribution_immutable();
create trigger referral_details_no_truncate before truncate on public.referral_real_activity_details for each statement execute function public.referral_attribution_immutable();

alter function public.referral_record_real_activity(jsonb) rename to referral_record_real_activity_r5_base;
revoke all on function public.referral_record_real_activity_r5_base(jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_record_real_activity(input_in jsonb) returns void
language plpgsql security definer set search_path=pg_catalog as $fn$
declare a public.referral_real_activity; d public.referral_real_activity_details;
begin
  perform public.referral_record_real_activity_r5_base(input_in);
  if input_in->>'grossLamports' is null then return; end if; -- Old clients remain compatible; never guess a missing amount.
  if not exists(select 1 from public.referral_attribution_clusters where cluster=input_in->>'cluster' and expected_genesis=input_in->>'genesis')
    then raise exception 'activity details genesis mismatch'; end if;
  select * into strict a from public.referral_real_activity where cluster=input_in->>'cluster' and signature=input_in->>'signature' and event_index=(input_in->>'eventIndex')::int;
  insert into public.referral_real_activity_details(activity_id,market_name,gross_lamports,platform_fee_lamports,creator_fee_lamports)
    values(a.id,nullif(input_in->>'marketName',''),(input_in->>'grossLamports')::bigint,(input_in->>'platformFeeLamports')::bigint,(input_in->>'creatorFeeLamports')::bigint)
    on conflict do nothing;
  select * into strict d from public.referral_real_activity_details where activity_id=a.id;
  if d.gross_lamports<>(input_in->>'grossLamports')::bigint or d.platform_fee_lamports<>(input_in->>'platformFeeLamports')::bigint
    or d.creator_fee_lamports<>(input_in->>'creatorFeeLamports')::bigint then raise exception 'conflicting activity amount replay'; end if;
end $fn$;
revoke all on function public.referral_record_real_activity(jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_record_real_activity(jsonb) to service_role;

create function public.referral_missing_activity_details(did_in text,environment_in text,cluster_in text,wallet_in text) returns table(signature text)
language sql stable security definer set search_path=pg_catalog as $fn$
  select a.signature from public.referral_real_activity a
  join public.referral_financial_identities i on i.did=did_in and i.environment=environment_in
  where a.cluster=cluster_in and a.wallet=wallet_in and (a.referred_did=did_in or a.referrer_did=did_in)
    and not exists(select 1 from public.referral_real_activity_details d where d.activity_id=a.id)
  group by a.signature order by max(a.finalized_at) desc,a.signature limit 2
$fn$;
revoke all on function public.referral_missing_activity_details(text,text,text,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_missing_activity_details(text,text,text,text) to service_role;

-- Private reporting helper: no API/client EXECUTE and no direct table grants.
create function public.referral_activity_item(activity_in uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog as $fn$
  select jsonb_build_object('id',a.id,'signature',a.signature,'cluster',a.cluster,'isBuy',a.is_buy,'date',a.finalized_at,
    'market',a.market,'marketName',d.market_name,'grossLamports',d.gross_lamports::text,
    'platformFeeLamports',d.platform_fee_lamports::text,'creatorFeeLamports',d.creator_fee_lamports::text,
    'commissionLamports',(select coalesce(sum(c.commission_lamports),0)::text from public.referral_commissions c
      where c.cluster=a.cluster and c.trade_signature=a.signature and c.event_index=a.event_index and c.referred_wallet=a.wallet
        and c.status in ('available','reserved','paid')
        and exists(select 1 from public.referral_financial_wallets w where w.did=a.referrer_did and w.wallet=c.referrer_wallet)),
    'pendingCommissionLamports',(select coalesce(sum(c.commission_lamports),0)::text from public.referral_commissions c
      where c.cluster=a.cluster and c.trade_signature=a.signature and c.event_index=a.event_index and c.referred_wallet=a.wallet and c.status='pending'
        and exists(select 1 from public.referral_financial_wallets w where w.did=a.referrer_did and w.wallet=c.referrer_wallet)))
  from public.referral_real_activity a left join public.referral_real_activity_details d on d.activity_id=a.id where a.id=activity_in
$fn$;
revoke all on function public.referral_activity_item(uuid) from public,anon,authenticated,service_role,referral_attribution_verifier;
alter function public.referral_attribution_command(text,jsonb) rename to referral_attribution_command_r5_base;
revoke all on function public.referral_attribution_command_r5_base(text,jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_attribution_command(action_in text,input_in jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb;
begin
  result:=public.referral_attribution_command_r5_base(action_in,input_in);
  if action_in<>'summary' then return result; end if;
  return result||jsonb_build_object('verifiedTransactionCount',(select count(distinct signature)::text from public.referral_real_activity where cluster=input_in->>'cluster' and referrer_did=input_in->>'did'),
    'activityHistory',(select coalesce(jsonb_agg(public.referral_activity_item(id) order by finalized_at desc,id desc),'[]'::jsonb) from
      (select id,finalized_at from public.referral_real_activity where cluster=input_in->>'cluster' and referrer_did=input_in->>'did' order by finalized_at desc,id desc limit 25) recent));
end $fn$;
revoke all on function public.referral_attribution_command(text,jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_attribution_command(text,jsonb) to referral_attribution_verifier;

alter function public.referral_financial_admin_command(text,jsonb,text) rename to referral_financial_admin_command_r5_base;
revoke all on function public.referral_financial_admin_command_r5_base(text,jsonb,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_financial_admin_command(action_in text,input_in jsonb,actor_in text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb; owner_did text; offset_value integer:=coalesce((input_in->>'offset')::int,0);
begin
  if action_in='overview' then
    result:=public.referral_financial_admin_command_r5_base(action_in,input_in,actor_in);
    return jsonb_set(result,'{totals,generatedLamports}',to_jsonb((select coalesce(sum(commission_lamports),0)::text from public.referral_commissions where cluster=input_in->>'cluster' and status in ('available','reserved','paid'))))
      ||jsonb_build_object('referrers',(select coalesce(jsonb_agg(item||jsonb_build_object('generatedLamports',
        (select coalesce(sum(c.commission_lamports),0)::text from public.referral_commissions c where c.cluster=input_in->>'cluster' and c.status in ('available','reserved','paid')
          and exists(select 1 from public.referral_financial_wallets w where w.did=item->>'did' and w.wallet=c.referrer_wallet)))),'[]'::jsonb) from jsonb_array_elements(result->'referrers') item));
  end if;
  if action_in<>'referrer_details' then return public.referral_financial_admin_command_r5_base(action_in,input_in,actor_in); end if;
  -- Delegate to the installed authorization/cluster guard BEFORE any data read.
  result:=public.referral_financial_admin_command_r5_base('overview',jsonb_build_object('cluster',input_in->>'cluster'),actor_in);
  if offset_value<0 or offset_value>10000 then raise exception 'invalid detail pagination'; end if;
  select did into strict owner_did from public.referral_financial_wallets where wallet=input_in->>'referrerWallet';
  return jsonb_build_object('cluster',input_in->>'cluster','referrerWallet',input_in->>'referrerWallet','offset',offset_value,
    'referredCount',(select count(*)::text from public.referral_financial_relationships where referrer_did=owner_did),
    'referees',(select coalesce(jsonb_agg(item order by assigned_at,referred_did),'[]'::jsonb) from (
      select r.assigned_at,r.referred_did,jsonb_build_object(
        'id',encode(sha256(convert_to(r.referred_did,'UTF8')),'hex'),
        'wallets',(select coalesce(jsonb_agg(w.wallet order by w.wallet),'[]'::jsonb) from public.referral_financial_wallets w where w.did=r.referred_did),
        'tradeCount',(select count(distinct a.signature)::text from public.referral_real_activity a where a.cluster=input_in->>'cluster' and a.referred_did=r.referred_did),
        'amountCoverage',(select count(d.activity_id)::text from public.referral_real_activity a left join public.referral_real_activity_details d on d.activity_id=a.id where a.cluster=input_in->>'cluster' and a.referred_did=r.referred_did),
        'volumeLamports',(select case when count(*)=count(d.activity_id) then coalesce(sum(d.gross_lamports),0)::text else null end from public.referral_real_activity a left join public.referral_real_activity_details d on d.activity_id=a.id where a.cluster=input_in->>'cluster' and a.referred_did=r.referred_did),
        'knownVolumeLamports',(select coalesce(sum(d.gross_lamports),0)::text from public.referral_real_activity a join public.referral_real_activity_details d on d.activity_id=a.id where a.cluster=input_in->>'cluster' and a.referred_did=r.referred_did),
        'commissionLamports',(select coalesce(sum(c.commission_lamports),0)::text from public.referral_commissions c where c.cluster=input_in->>'cluster' and c.status in ('available','reserved','paid') and exists(select 1 from public.referral_financial_wallets w where w.did=r.referred_did and w.wallet=c.referred_wallet) and exists(select 1 from public.referral_financial_wallets w where w.did=owner_did and w.wallet=c.referrer_wallet)),
        'transactions',(select coalesce(jsonb_agg(public.referral_activity_item(id) order by finalized_at desc,id desc),'[]'::jsonb) from (select a.id,a.finalized_at from public.referral_real_activity a where a.cluster=input_in->>'cluster' and a.referred_did=r.referred_did order by finalized_at desc,id desc limit 100) tx)
      ) item from public.referral_financial_relationships r where r.referrer_did=owner_did order by r.assigned_at,r.referred_did offset offset_value limit 25) rows));
end $fn$;
revoke all on function public.referral_financial_admin_command(text,jsonb,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_financial_admin_command(text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
