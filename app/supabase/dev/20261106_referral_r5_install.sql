-- DEV R5 additive installer; manual execution only; closed by default.
begin;
set local lock_timeout='5s';
do $$ declare approved_project text := null; begin if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' then raise exception 'explicit DEV R5 installation approval required'; end if; end $$;

-- SOURCE: 20261106_referral_real_activity.sql
-- Additive financial-only activity. No activation, trading changes or payout.

set local lock_timeout='5s';
do $$ begin
  if current_user<>'postgres' or to_regprocedure('public.referral_attribution_command_c2_base(text,jsonb)') is null
    or to_regclass('public.referral_payout_execution_settings') is null
    or exists(select 1 from public.referral_financial_settings where commissions_enabled) then
    raise exception 'R4 installed and commissions disabled required'; end if;
end $$;
create table public.referral_real_activity (
  id uuid primary key default gen_random_uuid(),
  cluster text not null references public.referral_financial_settings(cluster),
  program_id text not null, signature text not null, event_index integer not null check(event_index>=0),
  wallet text not null, referred_did text not null, referrer_did text not null,
  eligibility_id uuid not null references public.referral_wallet_eligibility(id),
  market text not null, is_buy boolean not null, slot bigint not null check(slot>=0),
  finalized_at timestamptz not null, created_at timestamptz not null default clock_timestamp(),
  unique(cluster,signature,event_index), check(referred_did<>referrer_did)
);
create index referral_real_activity_owner on public.referral_real_activity(cluster,referrer_did,finalized_at desc);
create table public.referral_activity_jobs (
  cluster text not null references public.referral_financial_settings(cluster), wallet text not null,
  head_signature text, before_signature text, forward_before text, forward_head text, backfill_complete boolean not null default false,
  due_at timestamptz not null default '-infinity', lease_until timestamptz not null default '-infinity', lease uuid,
  primary key(cluster,wallet)
);
-- Mapping only: the existing indexer transaction queue remains the sole work queue.
create table public.referral_activity_sources (
  cluster text not null,wallet text not null,signature text not null,
  primary key(cluster,wallet,signature),
  foreign key(cluster,signature) references public.referral_indexer_transactions(cluster,signature)
);
alter table public.referral_real_activity enable row level security;
alter table public.referral_activity_jobs enable row level security;
alter table public.referral_activity_sources enable row level security;
revoke all on public.referral_real_activity,public.referral_activity_jobs,public.referral_activity_sources from public,anon,authenticated,service_role,referral_attribution_verifier;
create trigger referral_activity_immutable before update or delete on public.referral_real_activity
  for each row execute function public.referral_attribution_immutable();
create trigger referral_activity_no_truncate before truncate on public.referral_real_activity
  for each statement execute function public.referral_attribution_immutable();
create function public.referral_record_real_activity(input_in jsonb) returns void
language plpgsql security definer set search_path=pg_catalog as $fn$
declare e public.referral_wallet_eligibility; r public.referral_financial_relationships; old public.referral_real_activity;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'activity requires READ COMMITTED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('financial-wallet:'||(input_in->>'wallet'),0));
  select * into old from public.referral_real_activity where cluster=input_in->>'cluster'
    and signature=input_in->>'signature' and event_index=(input_in->>'eventIndex')::integer;
  if found then
    if old.wallet is distinct from input_in->>'wallet' or old.program_id is distinct from input_in->>'programId'
      or old.market is distinct from input_in->>'market' or old.is_buy is distinct from (input_in->>'isBuy')::boolean
      or old.slot is distinct from (input_in->>'slot')::bigint or old.finalized_at is distinct from (input_in->>'finalizedAt')::timestamptz then
      raise exception 'conflicting activity replay'; end if;
    return;
  end if;
  select x.* into e from public.referral_wallet_eligibility x
    join public.referral_wallet_proofs p on p.id=x.proof_id and p.revoked_at is null
    join public.referral_attribution_clusters g on g.cluster=x.cluster and g.expected_genesis=x.genesis
    join public.referral_financial_settings s on s.cluster=x.cluster and s.program_id=input_in->>'programId'
    where x.cluster=input_in->>'cluster' and x.wallet=input_in->>'wallet' and x.closed_at is null
      and x.genesis=input_in->>'genesis' and x.eligible_at<=(input_in->>'finalizedAt')::timestamptz
      and p.verified_at<=(input_in->>'finalizedAt')::timestamptz and x.eligible_after_slot<(input_in->>'slot')::bigint;
  if e.id is null then raise exception 'verified activity attribution required' using errcode='42501'; end if;
  select * into strict r from public.referral_financial_relationships where referred_did=e.referred_did;
  if r.assigned_at>(input_in->>'finalizedAt')::timestamptz or r.referrer_did=r.referred_did then raise exception 'activity predates attribution'; end if;
  insert into public.referral_real_activity(cluster,program_id,signature,event_index,wallet,referred_did,referrer_did,
    eligibility_id,market,is_buy,slot,finalized_at) values(input_in->>'cluster',input_in->>'programId',input_in->>'signature',
    (input_in->>'eventIndex')::integer,e.wallet,r.referred_did,r.referrer_did,e.id,input_in->>'market',
    (input_in->>'isBuy')::boolean,(input_in->>'slot')::bigint,(input_in->>'finalizedAt')::timestamptz);
end $fn$;
create function public.referral_claim_activity_job(did_in text,environment_in text,cluster_in text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare job public.referral_activity_jobs;
begin
  if not exists(select 1 from public.referral_financial_identities where did=did_in and environment=environment_in)
    then raise exception 'verified financial identity required' using errcode='42501'; end if;
  insert into public.referral_activity_jobs(cluster,wallet)
    select cluster_in,w.wallet from public.referral_financial_wallets w
    join public.referral_financial_relationships r on r.referred_did=w.did
    where (w.did=did_in or r.referrer_did=did_in)
    and exists(select 1 from public.referral_resolve_financial_attribution(cluster_in,w.wallet))
    on conflict do nothing;
  select j.* into job from public.referral_activity_jobs j
    join public.referral_financial_wallets w on w.wallet=j.wallet
    join public.referral_financial_relationships r on r.referred_did=w.did
    where j.cluster=cluster_in and (w.did=did_in or r.referrer_did=did_in)
      and exists(select 1 from public.referral_resolve_financial_attribution(cluster_in,w.wallet))
      and j.due_at<=clock_timestamp() and j.lease_until<=clock_timestamp()
    order by j.due_at,j.wallet for update of j skip locked limit 1;
  if job.wallet is null then return null; end if;
  update public.referral_activity_jobs set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes',
    due_at=clock_timestamp()+interval '30 seconds' where cluster=job.cluster and wallet=job.wallet returning * into job;
  return to_jsonb(job);
end $fn$;
create function public.referral_complete_activity_job(input_in jsonb) returns void
language plpgsql security definer set search_path=pg_catalog as $fn$
begin
  update public.referral_activity_jobs set head_signature=input_in->>'head',before_signature=input_in->>'before',
    forward_before=input_in->>'forwardBefore',forward_head=input_in->>'forwardHead',
    backfill_complete=(input_in->>'backfillComplete')::boolean,lease_until=clock_timestamp()
    where cluster=input_in->>'cluster' and wallet=input_in->>'wallet' and lease=(input_in->>'lease')::uuid
      and lease_until>clock_timestamp();
  if not found then raise exception 'activity lease expired'; end if;
end $fn$;
create function public.referral_enqueue_activity(cluster_in text,wallet_in text,rows_in jsonb) returns void
language plpgsql security definer set search_path=pg_catalog as $fn$
begin
  if jsonb_typeof(rows_in)<>'array' or jsonb_array_length(rows_in)>20 then raise exception 'bounded activity discovery required'; end if;
  insert into public.referral_indexer_transactions(cluster,signature,slot)
    select cluster_in,item->>'signature',(item->>'slot')::bigint from jsonb_array_elements(rows_in) item
    on conflict(cluster,signature) do update set status='pending',processed_at=null,next_retry_at=null
    where referral_indexer_transactions.status in ('processed','ignored')
      and not exists(select 1 from public.referral_real_activity a where a.cluster=cluster_in and a.signature=excluded.signature);
  insert into public.referral_activity_sources(cluster,wallet,signature)
    select cluster_in,wallet_in,item->>'signature' from jsonb_array_elements(rows_in) item on conflict do nothing;
end $fn$;
create function public.referral_claim_activity_transactions(cluster_in text,wallet_in text) returns setof public.referral_indexer_transactions
language plpgsql security definer set search_path=pg_catalog as $fn$
begin
  return query with candidates as (
    select q.cluster,q.signature from public.referral_indexer_transactions q
    join public.referral_activity_sources s on s.cluster=q.cluster and s.signature=q.signature
    where q.cluster=cluster_in and s.wallet=wallet_in and (
      (q.status in ('pending','retry') and (q.next_retry_at is null or q.next_retry_at<=clock_timestamp()))
      or (q.status='processing' and q.lease_expires_at<=clock_timestamp()))
    order by q.slot desc,q.signature limit 2 for update of q skip locked
  ) update public.referral_indexer_transactions q set status='processing',processed_at=null,attempt_count=q.attempt_count+1,
    lease_expires_at=clock_timestamp()+interval '5 minutes',next_retry_at=null from candidates c
    where q.cluster=c.cluster and q.signature=c.signature returning q.*;
end $fn$;
alter function public.referral_attribution_command(text,jsonb) rename to referral_attribution_command_r4_base;
revoke all on function public.referral_attribution_command_r4_base(text,jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_attribution_command(action_in text,input_in jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb; did_value text:=input_in->>'did';
begin
  result:=public.referral_attribution_command_r4_base(action_in,input_in);
  if action_in<>'summary' then return result; end if;
  return result||jsonb_build_object('activityVersion',1,
    'activeTraderDefinition','Distinct referred identities with a finalized, verified REAL BUY or SELL after verified wallet eligibility; independent of commissions.',
    'activeTraders',(select count(distinct referred_did)::text from public.referral_real_activity where cluster=input_in->>'cluster' and referrer_did=did_value),
    'generatedLamports',(select coalesce(sum(commission_lamports),0)::text from public.referral_commissions c
      where c.cluster=input_in->>'cluster' and c.status in ('available','reserved','paid')
        and exists(select 1 from public.referral_financial_wallets w where w.wallet=c.referrer_wallet and w.did=did_value)),
    'activityHistory',(select coalesce(jsonb_agg(item order by stamp desc,id desc),'[]'::jsonb) from (
      select a.id,a.finalized_at stamp,jsonb_build_object('id',a.id,'signature',a.signature,'cluster',a.cluster,
        'isBuy',a.is_buy,'date',a.finalized_at) item from public.referral_real_activity a
      where a.cluster=input_in->>'cluster' and a.referrer_did=did_value order by a.finalized_at desc,a.id desc limit 25) history));
end $fn$;
revoke all on function public.referral_attribution_command(text,jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_attribution_command(text,jsonb) to referral_attribution_verifier;
alter function public.referral_financial_admin_command(text,jsonb,text) rename to referral_financial_admin_command_r4_base;
revoke all on function public.referral_financial_admin_command_r4_base(text,jsonb,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_financial_admin_command(action_in text,input_in jsonb,actor_in text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb;
begin
  result:=public.referral_financial_admin_command_r4_base(action_in,input_in,actor_in);
  if action_in<>'overview' then return result; end if;
  return result||jsonb_build_object('activeTraderDefinition','Distinct referred identities with verified finalized REAL activity, independent of commissions.',
    'activeTraders',(select count(distinct referred_did)::text from public.referral_real_activity where cluster=input_in->>'cluster'),
    'referrers',(select coalesce(jsonb_agg(item||jsonb_build_object('activeTraders',
      (select count(distinct a.referred_did)::text from public.referral_real_activity a where a.cluster=input_in->>'cluster' and a.referrer_did=item->>'did'))),'[]'::jsonb)
      from jsonb_array_elements(result->'referrers') item));
end $fn$;
revoke all on function public.referral_financial_admin_command(text,jsonb,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_financial_admin_command(text,jsonb,text) to service_role;
revoke all on function public.referral_record_real_activity(jsonb),public.referral_claim_activity_job(text,text,text),
  public.referral_complete_activity_job(jsonb),public.referral_enqueue_activity(text,text,jsonb),public.referral_claim_activity_transactions(text,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_record_real_activity(jsonb),public.referral_claim_activity_job(text,text,text),
  public.referral_complete_activity_job(jsonb),public.referral_enqueue_activity(text,text,jsonb),public.referral_claim_activity_transactions(text,text) to service_role;
create function public.referral_next_activity_identity(cluster_in text,environment_in text) returns text
language sql stable security definer set search_path=pg_catalog as $fn$
  select w.did from public.referral_financial_wallets w
    join public.referral_financial_identities i on i.did=w.did and i.environment=environment_in
    join public.referral_financial_relationships r on r.referred_did=w.did
    left join public.referral_activity_jobs j on j.cluster=cluster_in and j.wallet=w.wallet
    where exists(select 1 from public.referral_resolve_financial_attribution(cluster_in,w.wallet))
      and (j.wallet is null or (j.due_at<=clock_timestamp() and j.lease_until<=clock_timestamp()))
    group by w.did order by min(coalesce(j.due_at,'-infinity'::timestamptz)),w.did limit 1
$fn$;
revoke all on function public.referral_next_activity_identity(text,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_next_activity_identity(text,text) to service_role;

-- SOURCE: 20261106_referral_devnet_automatic_gate.sql
-- DEV-only optional successor to signature-specific tests. Installs CLOSED.
-- Owner-approved pair + finalized start boundary + maximum 15 minutes, BUY/SELL.

set local lock_timeout='5s';
do $$ begin
  if current_user<>'postgres' or exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or to_regclass('public.referral_devnet_manual_gate') is null then raise exception 'closed DEV manual baseline required'; end if;
end $$;
create table public.referral_devnet_automatic_gate (
  singleton boolean primary key default true check(singleton), enabled boolean not null default false,
  genesis text not null check(genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'),
  buyer_wallet text not null,referrer_wallet text not null check(buyer_wallet<>referrer_wallet),
  starts_at timestamptz not null,start_slot bigint not null check(start_slot>=0),
  expires_at timestamptz not null check(expires_at>starts_at and expires_at<=starts_at+interval '15 minutes')
);
alter table public.referral_devnet_automatic_gate enable row level security;
revoke all on public.referral_devnet_automatic_gate from public,anon,authenticated,service_role,referral_attribution_verifier;
do $patch$
declare definition text; src text;
begin
  select pg_get_functiondef(oid),prosrc into strict definition,src from pg_proc where oid='public.referral_localhost_activation_guard()'::regprocedure
    and prosecdef and pg_get_userbyid(proowner)='postgres' and proconfig=array['search_path=pg_catalog'];
  -- Exact approved raw bodies: compact source and token-identical DEV formatting.
  if encode(sha256(convert_to(src,'UTF8')),'hex') not in ('9681b782f1ed7291f72c5162f4e3864cd97aa254c96a32df885082257c5ee951','ba46e95d66a0358b97561ea2021dd044fb35ace497859c944774c1210c796a92') then raise exception 'activation guard baseline differs'; end if;
  if cardinality(string_to_array(src,E'\nbegin\n'))<>2 then raise exception 'unexpected guard injection boundary'; end if;
  definition:=replace(definition,E'\nbegin\n',E'\nbegin\n'
    ||$inject$  if new.commissions_enabled and new.cluster='devnet' and new.commission_bps=3000
      and new.program_id='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ' and exists(
      select 1 from public.referral_devnet_automatic_gate g join public.referral_attribution_clusters c on c.cluster='devnet' and c.expected_genesis=g.genesis
      where g.enabled and clock_timestamp()>=g.starts_at and clock_timestamp()<g.expires_at
        and new.activation_at=g.starts_at and new.activation_slot=g.start_slot) then return new; end if;
$inject$);
  execute definition;
  select pg_get_functiondef(oid),prosrc into strict definition,src from pg_proc where oid='public.referral_devnet_manual_commission_guard()'::regprocedure
    and prosecdef and pg_get_userbyid(proowner)='postgres' and proconfig=array['search_path=pg_catalog'];
  -- Exact approved raw bodies: compact source and token-identical DEV formatting.
  if encode(sha256(convert_to(src,'UTF8')),'hex') not in ('3ea8c9d077abb3d6d843729ec5b9f549403f8166da7ecfdc747879451e25ae5a','b0c3296a7cb4ad1da553842d131f2526e63096e0248821197dae49c7601de594') then raise exception 'manual commission guard baseline differs'; end if;
  if cardinality(string_to_array(src,E'\nbegin\n'))<>2 then raise exception 'unexpected guard injection boundary'; end if;
  definition:=replace(definition,E'\nbegin\n',E'\nbegin\n'
    ||$inject$  if new.cluster='devnet' and new.commission_bps=3000
      and new.program_id='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ' and exists(
      select 1 from public.referral_devnet_automatic_gate g join public.referral_attribution_clusters c on c.cluster='devnet' and c.expected_genesis=g.genesis
      where g.enabled and clock_timestamp()>=g.starts_at and clock_timestamp()<g.expires_at
        and new.trade_finalized_at>=g.starts_at and new.trade_finalized_at<g.expires_at and new.trade_slot>g.start_slot
        and new.referred_wallet=g.buyer_wallet and new.referrer_wallet=g.referrer_wallet) then return new; end if;
$inject$);
  execute definition;
end $patch$;
-- Existing manual checks remain as fallback; no trigger is dropped/disabled.

commit;
