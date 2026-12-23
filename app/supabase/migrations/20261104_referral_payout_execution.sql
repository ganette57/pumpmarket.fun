-- No activation, no funds movement. Existing ledger/batch/transition functions reused.
begin;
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
commit;
