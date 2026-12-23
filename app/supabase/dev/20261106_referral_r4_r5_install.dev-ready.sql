-- DEV ONLY: expected project gvdgsulnogkmtdbwftcs (funmarket-dev-clone).
-- Select that project in SQL Editor BEFORE executing this complete file.
-- This project ref is an operator assertion, not server-side project discovery.
-- READ-ONLY catalog check confirmed incomplete/missing R4 prerequisites on DEV.
-- Installs the four missing R4 additions, then R5, atomically, CLOSED.
-- No existing attribution, commission, payout or audit row is modified/deleted.
begin;
set local lock_timeout='5s';
do $preflight$
declare approved_project text := 'gvdgsulnogkmtdbwftcs';
  name text;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user<>'postgres'
    then raise exception 'approved DEV project and postgres owner required'; end if;
  if to_regprocedure('public.referral_attribution_command_c2_base(text,jsonb)') is null
    or to_regprocedure('public.referral_financial_admin_command(text,jsonb,text)') is null
    or to_regclass('public.referral_devnet_manual_gate') is null
    then raise exception 'installed C/reporting/manual DEV prerequisites required'; end if;
  if (select count(*) from public.referral_financial_settings)<>2
    or not exists(select 1 from public.referral_financial_settings where cluster='devnet' and program_id='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ')
    or not exists(select 1 from public.referral_financial_settings where cluster='mainnet-beta')
    or exists(select 1 from public.referral_financial_settings where commissions_enabled or minimum_payout_lamports<10000000)
    then raise exception 'both clusters must be installed with commissions disabled and minimum >= 0.01 SOL'; end if;
  if exists(select 1 from public.referral_devnet_manual_gate where expires_at>clock_timestamp())
    then raise exception 'close the existing manual window before installation'; end if;
  foreach name in array array['referral_admin_command_nonces','referral_payout_execution_settings',
    'referral_payout_execution_intents','referral_external_payout_packages','referral_real_activity',
    'referral_activity_jobs','referral_activity_sources','referral_devnet_automatic_gate'] loop
    if to_regclass('public.'||name) is not null then raise exception 'unexpected existing object: %; stop, do not rerun',name; end if;
  end loop;
  if to_regprocedure('public.referral_attribution_command_r4_base(text,jsonb)') is not null
    or to_regprocedure('public.referral_financial_admin_command_r4_base(text,jsonb,text)') is not null
    or to_regprocedure('public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint)') is not null
    or to_regprocedure('public.referral_claim_payout_execution(jsonb)') is not null
    or to_regprocedure('public.referral_pin_external_payout_package(jsonb)') is not null
    then raise exception 'unexpected partial R4/R5 function installation; stop'; end if;
end $preflight$;
-- Verify BOTH exact reviewed bodies and metadata before the first R4/R5 DDL.
-- No normalization or wildcard acceptance at installation time.
do $reviewed_guard_preflight$
declare expected record;
begin
  for expected in select * from (values
    ('public.referral_localhost_activation_guard()',
      '9681b782f1ed7291f72c5162f4e3864cd97aa254c96a32df885082257c5ee951',
      'ba46e95d66a0358b97561ea2021dd044fb35ace497859c944774c1210c796a92',
      'public.referral_financial_settings','referral_localhost_activation_guard',23),
    ('public.referral_devnet_manual_commission_guard()',
      '3ea8c9d077abb3d6d843729ec5b9f549403f8166da7ecfdc747879451e25ae5a',
      'b0c3296a7cb4ad1da553842d131f2526e63096e0248821197dae49c7601de594',
      'public.referral_commissions','referral_devnet_manual_commission_guard',7)
    ) as specs(signature,compact_hash,reviewed_dev_hash,table_name,trigger_name,trigger_type)
  loop
    if not exists(select 1 from pg_proc p join pg_language l on l.oid=p.prolang
      join pg_trigger t on t.tgfoid=p.oid
      where p.oid=to_regprocedure(expected.signature)
        and pg_get_userbyid(p.proowner)='postgres' and p.prosecdef and l.lanname='plpgsql'
        and p.prokind='f' and p.pronargs=0 and p.prorettype='pg_catalog.trigger'::regtype
        and p.proconfig=array['search_path=pg_catalog']
        and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') in(expected.compact_hash,expected.reviewed_dev_hash)
        and not t.tgisinternal and t.tgrelid=to_regclass(expected.table_name)
        and t.tgname=expected.trigger_name and t.tgenabled='O' and t.tgtype=expected.trigger_type and t.tgqual is null)
      then raise exception 'DEV guard baseline differs: %',expected.signature; end if;
  end loop;
end $reviewed_guard_preflight$;

-- SOURCE: 20261104_referral_admin_wallet_authorization.sql
-- Additive Referral-only change. Run manually, with commissions disabled.

do $preflight$
declare definition text;
  needle text := 'or actor_in not like ''did:privy:%'' then raise exception ''verified admin identity required''';
begin
  if exists(select 1 from public.referral_financial_settings where commissions_enabled) then
    raise exception 'install only while commissions are disabled'; end if;
  select pg_get_functiondef('public.referral_financial_admin_command(text,jsonb,text)'::regprocedure) into strict definition;
  if (length(definition)-length(replace(definition,needle,'')))/length(needle) <> 1 then
    raise exception 'unexpected financial admin definition; installation aborted'; end if;
  -- Preserve the existing financial body, checks, grants and reporting contracts.
  definition := replace(definition,needle,
    'or (actor_in not like ''did:privy:%'' and actor_in !~ ''^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'') then raise exception ''verified admin identity required''');
  execute definition;
end $preflight$;
create table public.referral_admin_command_nonces (
  nonce text primary key check(nonce ~ '^[a-f0-9]{64}$'),
  actor text not null check(actor ~ '^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  action text not null,
  consumed_at timestamptz not null default clock_timestamp()
);
alter table public.referral_admin_command_nonces enable row level security;
revoke all on public.referral_admin_command_nonces from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_financial_wallet_admin_command(
  action_in text,input_in jsonb,actor_in text,nonce_in text,expires_in bigint
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb;
begin
  if expires_in is null or expires_in <= extract(epoch from clock_timestamp())::bigint
    or expires_in > extract(epoch from clock_timestamp())::bigint+300
    or actor_in is null or actor_in !~ '^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'
    or nonce_in is null or nonce_in !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid or expired admin wallet proof' using errcode='42501'; end if;
  -- Unique insert and command share one transaction: no successful proof reuse.
  insert into public.referral_admin_command_nonces(nonce,actor,action) values(nonce_in,actor_in,action_in);
  result:=public.referral_financial_admin_command(action_in,input_in,actor_in);
  insert into public.referral_financial_admin_audit(actor,action,metadata)
    values(actor_in,'wallet_command_verified',jsonb_build_object('nonce',nonce_in,'command',action_in,'input',input_in));
  return result;
end $fn$;
revoke all on function public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint)
  from public,anon,authenticated,referral_attribution_verifier;
grant execute on function public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint) to service_role;


-- SOURCE: 20261104_referral_payout_execution.sql
-- No activation, no funds movement. Existing ledger/batch/transition functions reused.

create table public.referral_payout_execution_settings (
  cluster text primary key references public.referral_financial_settings(cluster),
  enabled boolean not null default false,
  treasury_wallet text check(treasury_wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  check(not enabled or treasury_wallet is not null)
);
insert into public.referral_payout_execution_settings(cluster) values('devnet'),('mainnet-beta');
create table public.referral_payout_execution_intents (
  payout_id uuid primary key references public.referral_payouts(id),
  cluster text not null references public.referral_payout_execution_settings(cluster),
  source text not null,
  transaction_signature text not null unique,
  signed_transaction text not null check(length(signed_transaction) between 1 and 2000),
  blockhash text not null,
  last_valid_block_height bigint not null check(last_valid_block_height>=0),
  fee_lamports bigint not null check(fee_lamports>=0),
  amount_lamports bigint not null check(amount_lamports>=10000000),
  confirmed_slot bigint,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.referral_payout_execution_settings enable row level security;
alter table public.referral_payout_execution_intents enable row level security;
revoke all on public.referral_payout_execution_settings,public.referral_payout_execution_intents
  from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_claim_payout_execution(input_in jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare p public.referral_payouts; b public.referral_payout_batches; old public.referral_payout_execution_intents;
  cfg public.referral_payout_execution_settings; batch uuid; reserved numeric; observed bigint; fee bigint; balance bigint;
begin
  select batch_id into strict batch from public.referral_payouts where id=(input_in->>'payoutId')::uuid;
  select * into strict b from public.referral_payout_batches where id=batch for update;
  select * into strict p from public.referral_payouts where id=(input_in->>'payoutId')::uuid for update;
  perform pg_advisory_xact_lock(hashtextextended('referral-execution:'||b.cluster,0));
  select * into strict cfg from public.referral_payout_execution_settings where cluster=b.cluster;
  if not cfg.enabled or cfg.treasury_wallet is distinct from input_in->>'source' then raise exception 'payout execution disabled or treasury mismatch'; end if;
  if b.cluster is distinct from input_in->>'cluster' or p.referrer_wallet is distinct from input_in->>'recipient'
    or p.amount_lamports is distinct from (input_in->>'amountLamports')::bigint then raise exception 'payout plan mismatch'; end if;
  select * into old from public.referral_payout_execution_intents where payout_id=p.id;
  if found then
    if old.transaction_signature is distinct from input_in->>'signature'
      or old.signed_transaction is distinct from input_in->>'signedTransaction' then raise exception 'payout signature cannot be replaced'; end if;
    return jsonb_build_object('status',p.status,'signature',old.transaction_signature);
  end if;
  if b.status not in ('approved','processing') or p.status<>'approved' or b.approved_by is null
    or p.amount_lamports<greatest(b.minimum_payout_lamports,10000000)
    or b.scheduled_payout_date>(clock_timestamp() at time zone 'UTC')::date then raise exception 'approved due payout required'; end if;
  fee:=(input_in->>'feeLamports')::bigint; balance:=(input_in->>'balanceLamports')::bigint;
  observed:=(input_in->>'balanceSlot')::bigint;
  if fee is null or fee<0 or balance is null or balance<0 or observed is null or observed<0
    or observed<coalesce((select max(confirmed_slot) from public.referral_payout_execution_intents where cluster=b.cluster),0)
    then raise exception 'stale or invalid treasury observation'; end if;
  select coalesce(sum(i.amount_lamports::numeric+i.fee_lamports),0) into reserved
    from public.referral_payout_execution_intents i join public.referral_payouts x on x.id=i.payout_id
    where i.cluster=b.cluster and x.status<>'confirmed';
  if reserved+p.amount_lamports+fee>balance then raise exception 'insufficient unreserved treasury funds'; end if;
  insert into public.referral_payout_execution_intents(payout_id,cluster,source,transaction_signature,signed_transaction,
    blockhash,last_valid_block_height,fee_lamports,amount_lamports)
    values(p.id,b.cluster,cfg.treasury_wallet,input_in->>'signature',input_in->>'signedTransaction',input_in->>'blockhash',
      (input_in->>'lastValidBlockHeight')::bigint,fee,p.amount_lamports);
  perform public.referral_transition_payout(p.id,'approved','processing','payout-executor',input_in->>'signature',
    input_in->>'blockhash',(input_in->>'lastValidBlockHeight')::bigint);
  return jsonb_build_object('status','processing','signature',input_in->>'signature');
end $fn$;
create function public.referral_record_finalized_payout(input_in jsonb) returns void
language plpgsql security definer set search_path=pg_catalog as $fn$
declare p public.referral_payouts; b public.referral_payout_batches; i public.referral_payout_execution_intents; batch uuid;
begin
  select batch_id into strict batch from public.referral_payouts where id=(input_in->>'payoutId')::uuid;
  select * into strict b from public.referral_payout_batches where id=batch for update;
  select * into strict p from public.referral_payouts where id=(input_in->>'payoutId')::uuid for update;
  perform pg_advisory_xact_lock(hashtextextended('referral-execution:'||b.cluster,0));
  select * into strict i from public.referral_payout_execution_intents where payout_id=p.id;
  if i.transaction_signature is distinct from input_in->>'signature' or i.cluster is distinct from input_in->>'cluster'
    or i.amount_lamports is distinct from (input_in->>'amountLamports')::bigint
    or i.fee_lamports is distinct from (input_in->>'feeLamports')::bigint
    or (input_in->>'slot')::bigint is null or (input_in->>'slot')::bigint<0
    or (input_in->>'finalizedAt')::timestamptz is null then raise exception 'payout evidence mismatch'; end if;
  if p.status='confirmed' then
    if i.confirmed_slot is distinct from (input_in->>'slot')::bigint then raise exception 'conflicting finalization evidence'; end if;
    return;
  end if;
  if p.status not in ('processing','uncertain') then raise exception 'submitted payout required'; end if;
  perform public.referral_transition_payout(p.id,p.status,'confirmed','payout-reconciler',
    confirmation_slot_in=>(input_in->>'slot')::bigint,confirmed_at_in=>(input_in->>'finalizedAt')::timestamptz);
  update public.referral_payout_execution_intents set confirmed_slot=(input_in->>'slot')::bigint where payout_id=p.id;
end $fn$;
revoke all on function public.referral_claim_payout_execution(jsonb),public.referral_record_finalized_payout(jsonb)
  from public,anon,authenticated,referral_attribution_verifier;
grant execute on function public.referral_claim_payout_execution(jsonb),public.referral_record_finalized_payout(jsonb) to service_role;


-- SOURCE: 20261105_referral_external_signing.sql

alter table public.referral_financial_settings add constraint referral_financial_minimum_floor check(minimum_payout_lamports>=10000000);
create table public.referral_external_payout_packages (
  payout_id uuid primary key references public.referral_payouts(id),
  source text not null, unsigned_transaction text not null check(length(unsigned_transaction) between 1 and 2000),
  blockhash text not null,last_valid_block_height bigint not null check(last_valid_block_height>=0),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.referral_external_payout_packages enable row level security;
revoke all on public.referral_external_payout_packages from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_pin_external_payout_package(input_in jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare p public.referral_payouts; b public.referral_payout_batches; batch uuid; row public.referral_external_payout_packages;
begin
  select batch_id into strict batch from public.referral_payouts where id=(input_in->>'payoutId')::uuid;
  select * into strict b from public.referral_payout_batches where id=batch for update;
  select * into strict p from public.referral_payouts where id=(input_in->>'payoutId')::uuid for update;
  if b.status not in ('approved','processing') or p.status<>'approved' or b.approved_by is null
    or p.amount_lamports is distinct from (input_in->>'amountLamports')::bigint
    or p.referrer_wallet is distinct from input_in->>'recipient'
    or b.cluster is distinct from input_in->>'cluster'
    or input_in->>'source' is distinct from (select treasury_wallet from public.referral_payout_execution_settings where cluster=b.cluster)
    then raise exception 'approved payout package mismatch'; end if;
  insert into public.referral_external_payout_packages(payout_id,source,unsigned_transaction,blockhash,last_valid_block_height)
    values(p.id,input_in->>'source',input_in->>'unsignedTransaction',input_in->>'blockhash',(input_in->>'lastValidBlockHeight')::bigint)
    on conflict(payout_id) do nothing;
  select * into strict row from public.referral_external_payout_packages where payout_id=p.id;
  if row.source is distinct from input_in->>'source' then raise exception 'treasury cannot change after export'; end if;
  return jsonb_build_object('unsignedTransaction',row.unsigned_transaction,'lastValidBlockHeight',row.last_valid_block_height::text);
end $fn$;
create function public.referral_guard_external_payout() returns trigger
language plpgsql security definer set search_path=pg_catalog as $fn$
begin
  if tg_table_name='referral_payout_batches' then
    if new.status='cancelled' and exists(select 1 from public.referral_external_payout_packages e
      join public.referral_payouts p on p.id=e.payout_id where p.batch_id=new.id) then
      raise exception 'exported payout requires manual reconciliation before release'; end if;
  else
    if not exists(select 1 from public.referral_external_payout_packages e where e.payout_id=new.payout_id
      and e.source=new.source and e.blockhash=new.blockhash and e.last_valid_block_height=new.last_valid_block_height)
      then raise exception 'execution must match its pinned external package'; end if;
  end if;
  return new;
end $fn$;
create trigger referral_external_no_release before update of status on public.referral_payout_batches
  for each row execute function public.referral_guard_external_payout();
create trigger referral_external_execution_binding before insert on public.referral_payout_execution_intents
  for each row execute function public.referral_guard_external_payout();
revoke all on function public.referral_pin_external_payout_package(jsonb),public.referral_guard_external_payout()
  from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_pin_external_payout_package(jsonb) to service_role;
create function public.referral_read_approved_payout_plan(payout_id_in uuid,cluster_in text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb;
begin
  select jsonb_build_object('id',p.id,'cluster',b.cluster,'source',coalesce(i.source,e.source,c.treasury_wallet),
    'recipient',p.referrer_wallet,'amountLamports',p.amount_lamports::text,
    'batchStatus',b.status,'payoutStatus',p.status,'approvedBy',b.approved_by,'transactionSignature',p.transaction_signature)
    into result from public.referral_payouts p join public.referral_payout_batches b on b.id=p.batch_id
    join public.referral_payout_execution_settings c on c.cluster=b.cluster
    left join public.referral_payout_execution_intents i on i.payout_id=p.id
    left join public.referral_external_payout_packages e on e.payout_id=p.id
    where p.id=payout_id_in and b.cluster=cluster_in and b.status in ('approved','processing','completed','partial')
      and p.status in ('approved','processing','uncertain','confirmed') and b.approved_by is not null
      and coalesce(i.source,e.source,c.treasury_wallet) is not null
      and p.amount_lamports>=greatest(10000000,b.minimum_payout_lamports)
      and b.scheduled_payout_date<=(clock_timestamp() at time zone 'UTC')::date;
  if result is null then raise exception 'approved due payout or configured treasury missing'; end if;
  return result;
end $fn$;
revoke all on function public.referral_read_approved_payout_plan(uuid,text) from public,anon,authenticated,referral_attribution_verifier;
grant execute on function public.referral_read_approved_payout_plan(uuid,text) to service_role;
create or replace function public.referral_financial_wallet_admin_command(
  action_in text,input_in jsonb,actor_in text,nonce_in text,expires_in bigint
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb;
begin
  if expires_in is null or expires_in<=extract(epoch from clock_timestamp())::bigint
    or expires_in>extract(epoch from clock_timestamp())::bigint+300
    or actor_in is null or actor_in !~ '^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'
    or nonce_in is null or nonce_in !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid or expired admin wallet proof' using errcode='42501'; end if;
  insert into public.referral_admin_command_nonces(nonce,actor,action) values(nonce_in,actor_in,action_in);
  if action_in in ('export_payout','submit_payout','reconcile_payout') then
    result:=public.referral_read_approved_payout_plan((input_in->>'payoutId')::uuid,input_in->>'cluster');
  else result:=public.referral_financial_admin_command(action_in,input_in,actor_in); end if;
  if action_in='overview' then
    result:=result||jsonb_build_object('manualPaymentExecutionEnabled',
      (select enabled from public.referral_payout_execution_settings where cluster=input_in->>'cluster'));
  end if;
  insert into public.referral_financial_admin_audit(actor,action,metadata)
    values(actor_in,'wallet_command_verified',jsonb_build_object('nonce',nonce_in,'command',action_in,
      'input',input_in-'packageToken'-'signedTransaction'));
  return result;
end $fn$;
revoke all on function public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint)
  from public,anon,authenticated,referral_attribution_verifier;
grant execute on function public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint) to service_role;


-- SOURCE: 20261105_referral_atomic_reservation.sql
-- Freeze the exact commission ID set; concurrent new accrual belongs to a later snapshot.

do $patch$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.referral_prepare_weekly_payout_batch(text,timestamptz,timestamptz,date,text)'::regprocedure) into strict definition;
  needle:='  batch_id_out uuid;';
  if position(needle in definition)=0 or position('candidate_ids' in definition)>0 then raise exception 'unexpected reservation baseline'; end if;
  definition:=replace(definition,needle,needle||E'\n  candidate_ids uuid[];');
  needle:='  insert into public.referral_payout_batches (';
  replacement:=E'  select coalesce(array_agg(locked.id),array[]::uuid[]) into candidate_ids\n'
    ||E'  from (select id from public.referral_commissions where cluster=cluster_in\n'
    ||E'    and status=''available'' and payout_id is null and trade_finalized_at<period_end_in order by id for update) locked;\n\n';
  if position(needle in definition)=0 then raise exception 'unexpected batch insertion baseline'; end if;
  definition:=replace(definition,needle,replacement||needle);
  needle:='where cluster = cluster_in and status = ''available'' and payout_id is null';
  if position(needle in definition)=0 then raise exception 'unexpected reservation sum baseline'; end if;
  definition:=replace(definition,needle,needle||' and id = any(candidate_ids)');
  needle:='    and commission.cluster = cluster_in';
  if position(needle in definition)=0 then raise exception 'unexpected reservation update baseline'; end if;
  definition:=replace(definition,needle,needle||E'\n    and commission.id = any(candidate_ids)');
  execute definition;
end $patch$;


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

do $postflight$
begin
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or (select count(*) from public.referral_payout_execution_settings)<>2
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    or exists(select 1 from public.referral_devnet_automatic_gate)
    or exists(select 1 from public.referral_payout_execution_intents)
    or exists(select 1 from public.referral_external_payout_packages)
    or exists(select 1 from public.referral_real_activity)
    or exists(select 1 from public.referral_activity_jobs)
    or exists(select 1 from public.referral_activity_sources)
    then raise exception 'installation must finish closed, empty treasury, no execution or activity'; end if;
end $postflight$;
notify pgrst, 'reload schema';
select 'PASS_R4_R5_INSTALLED_COMMISSIONS_AND_PAYMENTS_DISABLED_TREASURY_EMPTY' as result;
commit;
