-- Additive program-wide discovery, Mainnet only. No financial activation/backfill.
begin;
set local lock_timeout='5s';
create table public.referral_program_discovery (
  cluster text primary key check(cluster='mainnet-beta'),
  program_id text not null, activation_slot bigint not null check(activation_slot>0),
  head text, before_signature text, target_head text,
  lease uuid, lease_until timestamptz,
  run_lease uuid, run_until timestamptz,
  last_started_at timestamptz, last_finished_at timestamptz, last_error text
);
alter table public.referral_program_discovery enable row level security;
revoke all on public.referral_program_discovery from public,anon,authenticated,service_role;
create function public.referral_program_discovery_command(action_in text,input_in jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $fn$
declare
  job public.referral_program_discovery; cfg public.referral_financial_settings; item jsonb; genesis text;
  candidate public.referral_indexer_transactions; prior_actor text; prior_action text;
begin
  if input_in->>'cluster' is distinct from 'mainnet-beta' then raise exception 'Mainnet discovery only'; end if;
  select * into strict cfg from public.referral_financial_settings where cluster='mainnet-beta';

  select expected_genesis into genesis from public.referral_attribution_clusters where cluster='mainnet-beta';
  if genesis is distinct from '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
    or input_in->>'genesis' is distinct from genesis then raise exception 'genesis mismatch'; end if;
  if action_in='status' then
    select * into job from public.referral_program_discovery where cluster='mainnet-beta';
    return jsonb_build_object('enabled',cfg.commissions_enabled,'running',coalesce(job.run_until>clock_timestamp(),false),
      'interrupted',coalesce(job.run_until<=clock_timestamp(),false),'discovering',job.before_signature is not null,
      'lastStartedAt',job.last_started_at,'lastFinishedAt',job.last_finished_at,'lastError',job.last_error,
      'activationSlot',cfg.activation_slot::text,'cursor',job.before_signature,
      'pending',(select count(*)::text from public.referral_indexer_transactions where cluster=cfg.cluster and status in ('pending','processing')),
      'processed',(select count(*)::text from public.referral_indexer_transactions where cluster=cfg.cluster and status='processed'),
      'ignored',(select count(*)::text from public.referral_indexer_transactions where cluster=cfg.cluster and status='ignored'),
      'retry',(select count(*)::text from public.referral_indexer_transactions where cluster=cfg.cluster and status='retry'),
      'failed',(select count(*)::text from public.referral_indexer_transactions where cluster=cfg.cluster and status='failed'));
  end if;
  if not cfg.commissions_enabled or cfg.activation_slot is null then return null; end if;
  insert into public.referral_program_discovery(cluster,program_id,activation_slot)
    values('mainnet-beta',cfg.program_id,cfg.activation_slot) on conflict do nothing;
  select * into strict job from public.referral_program_discovery where cluster='mainnet-beta' for update;
  if job.activation_slot<>cfg.activation_slot or job.program_id<>cfg.program_id then raise exception 'immutable discovery boundary changed'; end if;
  if action_in='start_run' then
    if input_in->>'actor' is null or input_in->>'actor' !~ '^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'
      or input_in->>'nonce' is null or input_in->>'nonce' !~ '^[a-f0-9]{64}$'
      or (input_in->>'expires')::bigint is null
      or (input_in->>'expires')::bigint<=extract(epoch from clock_timestamp())::bigint
      or (input_in->>'expires')::bigint>extract(epoch from clock_timestamp())::bigint+300 then
      raise exception 'invalid or expired manual calculation proof' using errcode='42501'; end if;
    -- Deliberate reuse is limited to this five-minute calculation command.
    -- All other Admin commands still use the existing single-use nonce path.
    insert into public.referral_admin_command_nonces(nonce,actor,action)
      values(input_in->>'nonce',input_in->>'actor','calculate_commissions') on conflict do nothing;
    select actor,action into strict prior_actor,prior_action from public.referral_admin_command_nonces where nonce=input_in->>'nonce';
    if prior_actor<>input_in->>'actor' or prior_action<>'calculate_commissions' then
      raise exception 'manual calculation nonce belongs to another command' using errcode='42501'; end if;
    if job.run_until>clock_timestamp() then return jsonb_build_object('busy',true); end if;
    update public.referral_program_discovery set run_lease=gen_random_uuid(),run_until=clock_timestamp()+interval '90 seconds',
      last_started_at=clock_timestamp(),last_error=null where cluster=job.cluster returning * into job;
    insert into public.referral_financial_admin_audit(actor,action,metadata)
      values(input_in->>'actor','manual_calculation_batch',jsonb_build_object('nonce',input_in->>'nonce','run',job.run_lease));
    return jsonb_build_object('runLease',job.run_lease);
  end if;
  if job.run_lease is null or job.run_until is null
    or job.run_lease is distinct from (input_in->>'runLease')::uuid or job.run_until<=clock_timestamp() then
    raise exception 'manual run lease missing or expired'; end if;
  if action_in='finish_run' then
    if input_in->>'error' is not null and input_in->>'error' not in ('ARCHIVAL_ANCHOR_UNAVAILABLE',
      'VERIFIED_TRANSACTION_RETRY','OLDEST_TRANSACTION_WAITING_OR_REVIEW_REQUIRED','VERIFIED_BATCH_UNAVAILABLE') then
      raise exception 'invalid diagnostic code'; end if;
    update public.referral_program_discovery set run_lease=null,run_until=null,last_finished_at=clock_timestamp(),
      last_error=input_in->>'error' where cluster=job.cluster;
    return '{}'::jsonb;
  elsif action_in='next' then
    if job.before_signature is not null then raise exception 'finish discovery before financial processing'; end if;
    select * into candidate from public.referral_indexer_transactions
      where cluster=job.cluster and status not in ('processed','ignored') order by slot,signature limit 1 for update;
    if not found or candidate.status='failed'
      or (candidate.status='processing' and candidate.lease_expires_at>clock_timestamp())
      or (candidate.status='retry' and candidate.next_retry_at>clock_timestamp()) then return null; end if;
    select * into candidate from public.referral_claim_indexer_transactions(job.cluster,1);
    return case when candidate.signature is null then null else jsonb_build_object('signature',candidate.signature,'slot',candidate.slot::text) end;
  end if;
  if action_in='claim' then
    if job.lease_until>clock_timestamp() then return null; end if;
    update public.referral_program_discovery set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '90 seconds'
      where cluster=job.cluster returning * into job;
    return to_jsonb(job);
  elsif action_in='complete' then
    if job.lease is null or job.lease_until is null
      or job.lease is distinct from (input_in->>'lease')::uuid or job.lease_until<=clock_timestamp() then
      raise exception 'discovery lease expired'; end if;
    if jsonb_typeof(input_in->'rows') is distinct from 'array' or jsonb_array_length(input_in->'rows')>50
      or (input_in->>'done') is null then raise exception 'bounded rows and completed state required'; end if;
    for item in select * from jsonb_array_elements(input_in->'rows') loop
      if (item->>'slot')!~'^[0-9]+$' or (item->>'slot')::bigint<job.activation_slot
        or (item->>'signature')!~'^[1-9A-HJ-NP-Za-km-z]{64,88}$' then raise exception 'invalid discovered row'; end if;
      insert into public.referral_indexer_transactions(cluster,signature,slot,status)
        values(job.cluster,item->>'signature',(item->>'slot')::bigint,'pending') on conflict do nothing;
    end loop;
    if not (input_in->>'done')::boolean and input_in->>'before' is null then raise exception 'pagination cursor required'; end if;
    update public.referral_program_discovery set
      head=case when (input_in->>'done')::boolean then coalesce(job.target_head,input_in->>'target',job.head) else job.head end,
      target_head=case when (input_in->>'done')::boolean then null else coalesce(job.target_head,input_in->>'target') end,
      before_signature=case when (input_in->>'done')::boolean then null else input_in->>'before' end,
      lease=null,lease_until=null where cluster=job.cluster;
    return jsonb_build_object('queued',jsonb_array_length(input_in->'rows'));
  end if;
  raise exception 'unknown discovery command';
end $fn$;
revoke all on function public.referral_program_discovery_command(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.referral_program_discovery_command(text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
