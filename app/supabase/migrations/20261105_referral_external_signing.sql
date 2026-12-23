begin;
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
commit;
