-- Referral Phase B: isolated indexer durability and verified attribution gate.
-- No legacy object is referenced or modified.
begin;

create table public.referral_verified_attributions (
  referred_wallet text primary key,
  referrer_wallet text not null,
  verified_at timestamptz not null,
  verified_slot bigint not null,
  proof_type text not null,
  proof_signature text not null unique,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint referral_verified_attributions_wallets_nonempty check (
    btrim(referred_wallet) <> '' and btrim(referrer_wallet) <> '' and referred_wallet <> referrer_wallet
  ),
  constraint referral_verified_attributions_slot_nonnegative check (verified_slot >= 0),
  constraint referral_verified_attributions_proof_nonempty check (btrim(proof_type) <> '' and btrim(proof_signature) <> ''),
  constraint referral_verified_attributions_revocation_order check (revoked_at is null or revoked_at >= verified_at)
);

create table public.referral_indexer_transactions (
  cluster text not null,
  signature text not null,
  slot bigint not null,
  status text not null default 'pending',
  attempt_count integer not null default 0,
  next_retry_at timestamptz,
  lease_expires_at timestamptz,
  last_error text,
  observed_at timestamptz not null default now(),
  processed_at timestamptz,
  primary key (cluster, signature),
  constraint referral_indexer_transactions_cluster check (cluster in ('devnet', 'mainnet-beta')),
  constraint referral_indexer_transactions_slot_nonnegative check (slot >= 0),
  constraint referral_indexer_transactions_status check (status in ('pending', 'processing', 'retry', 'processed', 'ignored', 'failed')),
  constraint referral_indexer_transactions_attempt_nonnegative check (attempt_count >= 0),
  constraint referral_indexer_transactions_terminal_time check (
    (status in ('processed', 'ignored', 'failed') and processed_at is not null)
    or (status not in ('processed', 'ignored', 'failed') and processed_at is null)
  )
);

create index referral_indexer_transactions_work_idx
  on public.referral_indexer_transactions (cluster, status, next_retry_at, lease_expires_at, slot);

create table public.referral_indexer_checkpoints (
  cluster text primary key,
  program_id text not null,
  finalized_slot bigint not null default 0,
  finalized_signature text,
  updated_at timestamptz not null default now(),
  constraint referral_indexer_checkpoints_cluster check (cluster in ('devnet', 'mainnet-beta')),
  constraint referral_indexer_checkpoints_program_nonempty check (btrim(program_id) <> ''),
  constraint referral_indexer_checkpoints_slot_nonnegative check (finalized_slot >= 0)
);

insert into public.referral_indexer_checkpoints (cluster, program_id) values
  ('devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ'),
  ('mainnet-beta', 'DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ');

create function public.referral_claim_indexer_transactions(cluster_in text, limit_in integer)
returns setof public.referral_indexer_transactions
language plpgsql
security definer
set search_path = pg_catalog
as $function$
begin
  if limit_in is null or limit_in < 1 or limit_in > 100 then
    raise exception 'indexer claim limit must be between 1 and 100';
  end if;
  return query
  with candidates as (
    select transaction.cluster, transaction.signature
    from public.referral_indexer_transactions as transaction
    where transaction.cluster = cluster_in
      and (
        (
          transaction.status in ('pending', 'retry')
          and (transaction.next_retry_at is null or transaction.next_retry_at <= now())
        )
        or (
          transaction.status = 'processing'
          and transaction.lease_expires_at is not null
          and transaction.lease_expires_at <= now()
        )
      )
    order by transaction.slot, transaction.signature
    for update skip locked
    limit limit_in
  )
  update public.referral_indexer_transactions as transaction
  set status = 'processing',
      attempt_count = transaction.attempt_count + 1,
      next_retry_at = null,
      lease_expires_at = now() + interval '5 minutes'
  from candidates
  where transaction.cluster = candidates.cluster and transaction.signature = candidates.signature
  returning transaction.*;
end;
$function$;

create function public.referral_advance_indexer_checkpoint(
  cluster_in text,
  program_id_in text,
  finalized_slot_in bigint,
  finalized_signature_in text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog
as $function$
begin
  if cluster_in is null or btrim(cluster_in) = ''
    or program_id_in is null or btrim(program_id_in) = ''
    or finalized_slot_in is null or finalized_slot_in < 0
    or finalized_signature_in is null or btrim(finalized_signature_in) = ''
  then
    raise exception 'complete checkpoint identity is required';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral-indexer:' || cluster_in, 0));
  if not exists (
    select 1 from public.referral_indexer_transactions
    where cluster = cluster_in
      and signature = finalized_signature_in
      and slot = finalized_slot_in
      and status in ('processed', 'ignored')
  ) then
    return false;
  end if;
  if exists (
    select 1 from public.referral_indexer_transactions
    where cluster = cluster_in and slot <= finalized_slot_in and status not in ('processed', 'ignored')
  ) then
    return false;
  end if;
  update public.referral_indexer_checkpoints
  set finalized_slot = finalized_slot_in, finalized_signature = finalized_signature_in, updated_at = now()
  where cluster = cluster_in and program_id = program_id_in and finalized_slot <= finalized_slot_in;
  return found;
end;
$function$;

alter table public.referral_verified_attributions enable row level security;
alter table public.referral_indexer_transactions enable row level security;
alter table public.referral_indexer_checkpoints enable row level security;

revoke all on table public.referral_verified_attributions from public, anon, authenticated, service_role;
revoke all on table public.referral_indexer_transactions from public, anon, authenticated, service_role;
revoke all on table public.referral_indexer_checkpoints from public, anon, authenticated, service_role;

-- The indexer may read verified proofs but cannot manufacture or mutate them.
grant select on table public.referral_verified_attributions to service_role;
grant select on table public.referral_indexer_transactions to service_role;
grant insert (cluster, signature, slot, status) on table public.referral_indexer_transactions to service_role;
grant update (slot, status, next_retry_at, last_error, processed_at)
  on table public.referral_indexer_transactions to service_role;
grant select on table public.referral_indexer_checkpoints to service_role;

revoke all on function public.referral_claim_indexer_transactions(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.referral_advance_indexer_checkpoint(text, text, bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.referral_claim_indexer_transactions(text, integer) to service_role;
grant execute on function public.referral_advance_indexer_checkpoint(text, text, bigint, text) to service_role;

commit;
