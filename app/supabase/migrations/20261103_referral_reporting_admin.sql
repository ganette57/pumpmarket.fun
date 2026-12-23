-- DEV-only reporting and payout PREPARATION. No activation or payment execution.
-- Review/install manually. Never re-run already-installed migrations.
begin;
do $preflight$
declare approved_project text:=null;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' then raise exception 'explicit DEV project approval required'; end if;
  if to_regprocedure('public.referral_attribution_command(text,jsonb)') is null
    or to_regprocedure('public.referral_prepare_weekly_payout_batch(text,timestamptz,timestamptz,date,text)') is null
    or to_regclass('public.referral_financial_origins') is null then raise exception 'financial A/B/C/journey prerequisites missing'; end if;
  if to_regprocedure('public.referral_attribution_command_c2_base(text,jsonb)') is not null
    then raise exception 'reporting wrapper already present or conflicting'; end if;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    then raise exception 'install only while all commissions are disabled'; end if;
  if not exists(select 1 from pg_proc where oid='public.referral_attribution_command(text,jsonb)'::regprocedure
    and prosecdef and proowner=(select oid from pg_roles where rolname=current_user))
    then raise exception 'install as existing financial function owner'; end if;
  if not has_function_privilege('referral_attribution_verifier','public.referral_attribution_command(text,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.referral_attribution_command(text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.referral_attribution_command(text,jsonb)','EXECUTE')
    or has_function_privilege('service_role','public.referral_attribution_command(text,jsonb)','EXECUTE')
    then raise exception 'existing command permission boundary differs'; end if;
end $preflight$;

create table public.referral_financial_admin_audit (
  id uuid primary key default gen_random_uuid(),
  actor text not null check(length(actor) between 1 and 300),
  action text not null,
  metadata jsonb not null check(jsonb_typeof(metadata)='object'),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.referral_financial_admin_audit enable row level security;
revoke all on public.referral_financial_admin_audit from public,anon,authenticated,service_role,referral_attribution_verifier;
create trigger referral_admin_audit_immutable before update or delete on public.referral_financial_admin_audit
  for each row execute function public.referral_attribution_immutable();
create trigger referral_admin_audit_no_truncate before truncate on public.referral_financial_admin_audit
  for each statement execute function public.referral_attribution_immutable();

-- Preserve the exact installed command implementation as a non-executable
-- internal delegate. The LOGIN keeps ONLY its existing command capability.
alter function public.referral_attribution_command(text,jsonb) rename to referral_attribution_command_c2_base;
revoke all on function public.referral_attribution_command_c2_base(text,jsonb)
  from public,anon,authenticated,service_role,referral_attribution_verifier;

create function public.referral_attribution_command(action_in text,input_in jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb; did_value text:=input_in->>'did';
begin
  -- Delegate performs all origin/environment/DID/enrollment checks FIRST.
  result:=public.referral_attribution_command_c2_base(action_in,input_in);
  if action_in<>'summary' then return result; end if;
  return result || jsonb_build_object('reportVersion',1,
    'activeTraderDefinition','Distinct referred financial identities with at least one non-cancelled recorded commission, lifetime in this cluster.',
    'activeTraders',(select count(distinct e.referred_did)::text from public.referral_commissions c
      join public.referral_wallet_eligibility e on e.id=c.attribution_eligibility_id
      where c.cluster=input_in->>'cluster' and c.status<>'cancelled'
        and exists(select 1 from public.referral_financial_wallets w where w.wallet=c.referrer_wallet and w.did=did_value)),
    'generatedLamports',(select coalesce(sum(c.commission_lamports) filter(where c.status<>'cancelled'),0)::text
      from public.referral_commissions c where c.cluster=input_in->>'cluster'
        and exists(select 1 from public.referral_financial_wallets w where w.wallet=c.referrer_wallet and w.did=did_value)),
    'commissionHistory',(select coalesce(jsonb_agg(item order by stamp desc,id desc),'[]'::jsonb) from (
      select c.id,c.trade_finalized_at stamp,jsonb_build_object('id',c.id,'signature',c.trade_signature,'cluster',c.cluster,
        'feeSource',c.fee_source,'eligibleFeeLamports',c.eligible_fee_lamports::text,'commissionLamports',c.commission_lamports::text,
        'status',c.status,'date',c.trade_finalized_at) item
      from public.referral_commissions c where c.cluster=input_in->>'cluster'
        and exists(select 1 from public.referral_financial_wallets w where w.wallet=c.referrer_wallet and w.did=did_value)
      order by c.trade_finalized_at desc,c.id desc limit 25) history),
    'payoutHistory',(select coalesce(jsonb_agg(item order by stamp desc,id desc),'[]'::jsonb) from (
      select p.id,p.created_at stamp,jsonb_build_object('id',p.id,'amountLamports',p.amount_lamports::text,'status',p.status,
        'signature',p.transaction_signature,'confirmedAt',p.confirmed_at,'date',p.created_at) item
      from public.referral_payouts p join public.referral_payout_batches b on b.id=p.batch_id
      where b.cluster=input_in->>'cluster'
        and exists(select 1 from public.referral_financial_wallets w where w.wallet=p.referrer_wallet and w.did=did_value)
      order by p.created_at desc,p.id desc limit 25) history));
end $fn$;
revoke all on function public.referral_attribution_command(text,jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_attribution_command(text,jsonb) to referral_attribution_verifier;

-- A review flag is not cleared here. Ownership revocation preserves the ledger,
-- but requires payout review. Pending/cancelled/paid rows are never reservable.
create function public.referral_financial_block_reason(commission_in uuid)
returns text language sql stable security definer set search_path=pg_catalog as $fn$
  select case
    when c.status not in ('available','reserved') then 'status_'||c.status
    when c.attribution_eligibility_id is null then 'missing_attribution_evidence'
    when not exists(select 1 from public.referral_wallet_proofs p where p.wallet=c.referrer_wallet and p.revoked_at is null)
      then 'referrer_ownership_requires_review'
    when exists(select 1 from public.referral_financial_review_flags f
      join public.referral_financial_wallets w on w.did=f.did
      where w.wallet in (c.referrer_wallet,c.referred_wallet)) then 'identity_review_flag'
    else null end from public.referral_commissions c where c.id=commission_in
$fn$;
revoke all on function public.referral_financial_block_reason(uuid) from public,anon,authenticated,service_role,referral_attribution_verifier;

create function public.referral_financial_admin_command(action_in text,input_in jsonb,actor_in text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $fn$
declare
  limit_value integer:=50; offset_value integer:=0; wallet_value text:=nullif(input_in->>'wallet','');
  status_value text:=nullif(input_in->>'status',''); batch_value uuid; batch_row public.referral_payout_batches;
  cutoff timestamptz; minimum_value bigint; reason_value text; result jsonb;
begin
  if jsonb_typeof(input_in) is distinct from 'object' or actor_in is null or length(actor_in) not between 1 and 300
    or actor_in not like 'did:privy:%' then raise exception 'verified admin identity required' using errcode='42501'; end if;
  if input_in->>'cluster' is distinct from 'devnet' then raise exception 'admin financial DEVNET only' using errcode='42501'; end if;
  if action_in not in ('overview','prepare','approve','reject','set_minimum') then raise exception 'unsupported financial admin action'; end if;
  if wallet_value is not null and wallet_value !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then raise exception 'invalid wallet filter'; end if;
  if status_value is not null and status_value not in ('pending','available','reserved','paid','cancelled') then raise exception 'invalid status filter'; end if;
  limit_value:=least(50,greatest(1,coalesce((input_in->>'limit')::integer,50)));
  offset_value:=coalesce((input_in->>'offset')::integer,0);
  if offset_value<0 or offset_value>10000 then raise exception 'invalid financial pagination'; end if;
  if action_in<>'overview' then
    if exists(select 1 from public.referral_financial_settings where commissions_enabled)
      then raise exception 'DEV preparation requires all commissions disabled'; end if;
    -- Same cluster reservation lock as Phase A; stable lock order for every
    -- preparation/decision. No locks on unrelated application objects.
    perform pg_advisory_xact_lock(hashtextextended('referral-payout:devnet',0));
    if action_in='set_minimum' then
      if coalesce(input_in->>'minimumLamports','') !~ '^[1-9][0-9]{0,18}$' then raise exception 'positive integer lamports required'; end if;
      minimum_value:=(input_in->>'minimumLamports')::bigint;
      update public.referral_financial_settings set minimum_payout_lamports=minimum_value where cluster='devnet';
      insert into public.referral_financial_admin_audit(actor,action,metadata)
        values(actor_in,'minimum_updated',jsonb_build_object('cluster','devnet','minimumLamports',minimum_value::text));
    elsif action_in='prepare' then
      cutoff:=(input_in->>'cutoff')::timestamptz;
      if cutoff is null or not isfinite(cutoff) or cutoff>clock_timestamp() or cutoff<clock_timestamp()-interval '8 days'
        then raise exception 'recent non-future cutoff required'; end if;
      -- Preparing is a snapshot for the next Monday UTC, not executing a
      -- payment. Preserve Phase A's exact seven-day/Monday window constraint.
      cutoff:=(date_trunc('week',cutoff at time zone 'UTC') at time zone 'UTC')+interval '7 days';
      if exists(select 1 from public.referral_commissions where cluster='devnet' and status='available'
        and trade_finalized_at<cutoff and trade_finalized_at>clock_timestamp()) then raise exception 'future ledger evidence cannot be reserved'; end if;
      perform 1 from public.referral_commissions where cluster='devnet' and status='available'
        and trade_finalized_at<cutoff order by id for update;
      -- Phase A carries forward older available balances. Refuse the entire
      -- preparation rather than silently including any flagged beneficiary.
      if exists(select 1 from public.referral_commissions c where c.cluster='devnet' and c.status='available'
        and c.trade_finalized_at<cutoff and public.referral_financial_block_reason(c.id) is not null)
        then raise exception 'blocked commissions require review before preparation'; end if;
      select minimum_payout_lamports into strict minimum_value from public.referral_financial_settings where cluster='devnet';
      if not exists(select 1 from public.referral_commissions where cluster='devnet' and status='available' and trade_finalized_at<cutoff
        group by referrer_wallet having sum(commission_lamports::numeric)>=minimum_value) then raise exception 'no eligible beneficiary above minimum'; end if;
      batch_value:=public.referral_prepare_weekly_payout_batch('devnet',
        cutoff-interval '7 days',cutoff,(cutoff at time zone 'UTC')::date,actor_in);
    else
      batch_value:=(input_in->>'batchId')::uuid;
      select * into batch_row from public.referral_payout_batches where id=batch_value and cluster='devnet' for update;
      if not found then raise exception 'DEV batch not found'; end if;
      if action_in='approve' then
        if exists(select 1 from public.referral_commissions c where c.payout_id in
          (select id from public.referral_payouts where batch_id=batch_value)
          and public.referral_financial_block_reason(c.id) is not null)
          then raise exception 'blocked batch cannot be approved'; end if;
        perform public.referral_approve_payout_batch(batch_value,actor_in);
      else
        reason_value:=btrim(input_in->>'reason');
        if reason_value is null or length(reason_value) not between 1 and 500 then raise exception 'decision reason required'; end if;
        perform public.referral_cancel_payout_batch(batch_value,actor_in,reason_value);
      end if;
    end if;
    if action_in in ('prepare','approve') then
      if exists(select 1 from public.referral_payouts p where p.batch_id=batch_value and
        p.amount_lamports::numeric is distinct from (select coalesce(sum(c.commission_lamports::numeric),0)
          from public.referral_commissions c where c.payout_id=p.id and c.status='reserved'))
        then raise exception 'reservation total changed concurrently'; end if;
    end if;
    insert into public.referral_financial_admin_audit(actor,action,metadata)
      values(actor_in,action_in,jsonb_build_object('cluster','devnet','batchId',batch_value,'paymentExecuted',false));
    return jsonb_build_object('ok',true,'batchId',batch_value,'paymentExecuted',false);
  end if;

  select jsonb_build_object('cluster','devnet','paymentExecutionEnabled',false,
    'commissionsEnabled',(select commissions_enabled from public.referral_financial_settings where cluster='devnet'),
    'minimumLamports',(select minimum_payout_lamports::text from public.referral_financial_settings where cluster='devnet'),
    'activeTraderDefinition','Distinct referred identities with a non-cancelled recorded commission, lifetime DEVNET.',
    'totals',(select jsonb_build_object(
      'generatedLamports',coalesce(sum(commission_lamports) filter(where status<>'cancelled'),0)::text,
      'pendingLamports',coalesce(sum(commission_lamports) filter(where status='pending'),0)::text,
      'availableLamports',coalesce(sum(commission_lamports) filter(where status='available'),0)::text,
      'reservedLamports',coalesce(sum(commission_lamports) filter(where status='reserved'),0)::text,
      'paidLamports',coalesce(sum(commission_lamports) filter(where status='paid'),0)::text,
      'blockedLamports',coalesce(sum(commission_lamports) filter(where status in ('available','reserved') and public.referral_financial_block_reason(id) is not null),0)::text,
      'cancelledLamports',coalesce(sum(commission_lamports) filter(where status='cancelled'),0)::text)
      from public.referral_commissions where cluster='devnet'),
    'referrerCount',(select count(distinct referrer_did)::text from public.referral_financial_relationships),
    'referredCount',(select count(*)::text from public.referral_financial_relationships),
    'activeTraders',(select count(distinct e.referred_did)::text from public.referral_commissions c
      join public.referral_wallet_eligibility e on e.id=c.attribution_eligibility_id where c.cluster='devnet' and c.status<>'cancelled'),
    'referrers',(select coalesce(jsonb_agg(item order by did),'[]'::jsonb) from (
      select i.did,jsonb_build_object('did',i.did,'wallet',i.payout_wallet,
        'referredCount',(select count(*)::text from public.referral_financial_relationships r where r.referrer_did=i.did),
        'activeTraders',(select count(distinct e.referred_did)::text from public.referral_commissions c
          join public.referral_wallet_eligibility e on e.id=c.attribution_eligibility_id
          where c.cluster='devnet' and c.status<>'cancelled' and c.referrer_wallet=i.payout_wallet),
        'generatedLamports',coalesce(sum(c.commission_lamports) filter(where c.status<>'cancelled'),0)::text,
        'pendingLamports',coalesce(sum(c.commission_lamports) filter(where c.status='pending'),0)::text,
        'availableLamports',coalesce(sum(c.commission_lamports) filter(where c.status='available'),0)::text,
        'reservedLamports',coalesce(sum(c.commission_lamports) filter(where c.status='reserved'),0)::text,
        'paidLamports',coalesce(sum(c.commission_lamports) filter(where c.status='paid'),0)::text,
        'status',case when exists(select 1 from public.referral_financial_review_flags f where f.did=i.did)
          then 'review_required' else 'recorded' end) item
      from public.referral_financial_invites i left join public.referral_commissions c on c.referrer_wallet=i.payout_wallet and c.cluster='devnet'
      where exists(select 1 from public.referral_financial_relationships r where r.referrer_did=i.did)
        and (wallet_value is null or i.payout_wallet=wallet_value)
      group by i.did,i.payout_wallet order by i.did limit limit_value offset offset_value) refs),
    'commissions',(select coalesce(jsonb_agg(item order by stamp desc,id desc),'[]'::jsonb) from (
      select c.id,c.trade_finalized_at stamp,jsonb_build_object('id',c.id,'signature',c.trade_signature,'cluster',c.cluster,
        'traderWallet',c.referred_wallet,'referrerWallet',c.referrer_wallet,'feeSource',c.fee_source,
        'eligibleFeeLamports',c.eligible_fee_lamports::text,'commissionLamports',c.commission_lamports::text,
        'status',c.status,'date',c.trade_finalized_at,'blockReason',public.referral_financial_block_reason(c.id)) item
      from public.referral_commissions c where c.cluster='devnet' and (wallet_value is null or c.referrer_wallet=wallet_value)
        and (status_value is null or c.status=status_value)
      order by c.trade_finalized_at desc,c.id desc limit limit_value offset offset_value) commissions),
    'batches',(select coalesce(jsonb_agg(item order by stamp desc,id desc),'[]'::jsonb) from (
      select b.id,b.created_at stamp,jsonb_build_object('id',b.id,'status',b.status,'totalLamports',b.total_lamports::text,
        'minimumLamports',b.minimum_payout_lamports::text,'payoutCount',b.payout_count,'date',b.created_at,
        'cutoff',b.period_end,'scheduledDate',b.scheduled_payout_date,'approvedBy',b.approved_by,
        'beneficiaries',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'wallet',p.referrer_wallet,
          'amountLamports',p.amount_lamports::text,'status',p.status,'signature',p.transaction_signature,
          'confirmedAt',p.confirmed_at) order by p.referrer_wallet),'[]'::jsonb) from public.referral_payouts p where p.batch_id=b.id),
        'audit',(select coalesce(jsonb_agg(jsonb_build_object('action',a.action,'actor',a.actor,'date',a.created_at,
          'metadata',a.metadata) order by a.created_at,a.id),'[]'::jsonb) from public.referral_payout_audit a where a.batch_id=b.id)) item
      from public.referral_payout_batches b where b.cluster='devnet' order by b.created_at desc,b.id desc limit 20) batches),
    'pagination',jsonb_build_object('limit',limit_value,'offset',offset_value)) into result;
  return result;
end $fn$;
revoke all on function public.referral_financial_admin_command(text,jsonb,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_financial_admin_command(text,jsonb,text) to service_role;
-- Explicit postflight: no financial verifier capability was broadened.
do $postflight$
begin
  if has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE')
    or has_function_privilege('service_role','public.referral_attribution_command_c2_base(text,jsonb)','EXECUTE')
    or has_table_privilege('referral_attribution_verifier','public.referral_financial_admin_audit','SELECT,INSERT,UPDATE,DELETE')
    then raise exception 'reporting boundary failed'; end if;
end $postflight$;
commit;
