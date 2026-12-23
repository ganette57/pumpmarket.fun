-- R5.2 reporting only. No ledger writes, backfill, activation or new table grants.
begin;
set local lock_timeout='5s';
do $$ begin
  if current_user<>'postgres' or to_regclass('public.referral_real_activity_details') is null
    or exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'closed R5.1 baseline required'; end if;
end $$;
alter function public.referral_activity_item(uuid) rename to referral_activity_item_r51_base;
revoke all on function public.referral_activity_item_r51_base(uuid) from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_activity_item(activity_in uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog as $fn$
  with evidence as (
    select a.*,d.platform_fee_lamports,
      (select coalesce(sum(c.eligible_fee_lamports),0)::bigint from public.referral_commissions c
        where c.cluster=a.cluster and c.trade_signature=a.signature and c.event_index=a.event_index
          and c.referred_wallet=a.wallet and c.program_id=a.program_id and c.market_address=a.market
          and c.eligible_fee_lamports=d.creator_fee_lamports and c.fee_source='official_creator' and c.is_official
          and c.status in ('available','reserved','paid') and c.settled_at is not null and c.settlement_signature is not null
          and exists(select 1 from public.referral_financial_wallets w where w.wallet=c.referrer_wallet and w.did=a.referrer_did)) creator_verified,
      (select coalesce(sum(c.commission_lamports),0)::text from public.referral_commissions c
        where c.cluster=a.cluster and c.trade_signature=a.signature and c.event_index=a.event_index
          and c.referred_wallet=a.wallet and c.program_id=a.program_id and c.market_address=a.market and c.status<>'cancelled'
          and exists(select 1 from public.referral_financial_wallets w where w.wallet=c.referrer_wallet and w.did=a.referrer_did)) recorded,
      (select coalesce(jsonb_agg(distinct c.status),'[]'::jsonb) from public.referral_commissions c
        where c.cluster=a.cluster and c.trade_signature=a.signature and c.event_index=a.event_index
          and c.referred_wallet=a.wallet and c.program_id=a.program_id and c.market_address=a.market and c.status<>'cancelled'
          and exists(select 1 from public.referral_financial_wallets w where w.wallet=c.referrer_wallet and w.did=a.referrer_did)) statuses,
      (select commissions_enabled from public.referral_financial_settings where cluster=a.cluster) enabled
    from public.referral_real_activity a left join public.referral_real_activity_details d on d.activity_id=a.id where a.id=activity_in
  ) select public.referral_activity_item_r51_base(id)||jsonb_build_object(
    'eligiblePlatformFeeLamports',platform_fee_lamports::text,
    'verifiedCreatorFeeLamports',creator_verified::text,
    'estimatedCommissionLamports',case when platform_fee_lamports is null then null else
      (public.referral_calculate_commission_lamports(platform_fee_lamports,3000)+public.referral_calculate_commission_lamports(creator_verified,3000))::text end,
    'recordedCommissionLamports',recorded,'commissionStatuses',statuses,'commissionsEnabled',enabled,
    'estimateDefinition','Hypothetical 30% of verified platform fees plus independently settled official creator fees only. Not earned; no retroactive credit.') from evidence
$fn$;
revoke all on function public.referral_activity_item(uuid) from public,anon,authenticated,service_role,referral_attribution_verifier;

alter function public.referral_financial_admin_command(text,jsonb,text) rename to referral_financial_admin_command_r51_base;
revoke all on function public.referral_financial_admin_command_r51_base(text,jsonb,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_financial_admin_command(action_in text,input_in jsonb,actor_in text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb; entry jsonb; entries jsonb:='[]'; owner_did text; child_did text; estimate text; recorded text;
begin
  result:=public.referral_financial_admin_command_r51_base(action_in,input_in,actor_in);
  if action_in<>'referrer_details' then return result; end if;
  select did into strict owner_did from public.referral_financial_wallets where wallet=input_in->>'referrerWallet';
  for entry in select value from jsonb_array_elements(result->'referees') loop
    select r.referred_did into strict child_did from public.referral_financial_relationships r where r.referrer_did=owner_did
      and encode(sha256(convert_to(r.referred_did,'UTF8')),'hex')=entry->>'id';
    select case when count(*)=count(item->>'estimatedCommissionLamports') then coalesce(sum((item->>'estimatedCommissionLamports')::numeric),0)::text else null end into estimate
      from (select public.referral_activity_item(a.id) item from public.referral_real_activity a where a.cluster=input_in->>'cluster' and a.referred_did=child_did and a.referrer_did=owner_did) history;
    select coalesce(sum(c.commission_lamports),0)::text into recorded from public.referral_commissions c
      where c.cluster=input_in->>'cluster' and c.status<>'cancelled'
        and exists(select 1 from public.referral_financial_wallets w where w.did=child_did and w.wallet=c.referred_wallet)
        and exists(select 1 from public.referral_financial_wallets w where w.did=owner_did and w.wallet=c.referrer_wallet);
    entries:=entries||jsonb_build_array(entry||jsonb_build_object('estimatedCommissionLamports',estimate,'recordedCommissionLamports',recorded));
  end loop;
  return result||jsonb_build_object('referees',entries);
end $fn$;
revoke all on function public.referral_financial_admin_command(text,jsonb,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_financial_admin_command(text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
