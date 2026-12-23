-- =====================================================================
-- Referral commissions Phase A — additive accounting foundation
-- =====================================================================
-- New objects only. This migration does not alter legacy referrals,
-- transactions, Fun Points, market, Play, or application objects.
-- Financial activation is deliberately disabled by default.
-- =====================================================================

begin;

create table public.referral_financial_settings (
  cluster                       text primary key,
  program_id                    text not null,
  official_creator_wallets      text[] not null,
  commissions_enabled           boolean not null default false,
  activation_at                 timestamptz,
  activation_slot               bigint,
  commission_bps                integer not null default 3000,
  minimum_payout_lamports       bigint not null default 10000000,
  weekly_payout_iso_weekday     smallint not null default 1,
  payout_timezone               text not null default 'UTC',
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now(),
  constraint referral_financial_settings_cluster_nonempty
    check (btrim(cluster) <> ''),
  constraint referral_financial_settings_program_nonempty
    check (btrim(program_id) <> ''),
  constraint referral_financial_settings_creator_allowlist_nonempty
    check (cardinality(official_creator_wallets) > 0),
  constraint referral_financial_settings_creator_values_nonempty
    check (array_position(official_creator_wallets, '') is null),
  constraint referral_financial_settings_activation_slot_nonnegative
    check (activation_slot is null or activation_slot >= 0),
  constraint referral_financial_settings_explicit_activation
    check (not commissions_enabled or activation_at is not null or activation_slot is not null),
  constraint referral_financial_settings_bps_range
    check (commission_bps between 1 and 10000),
  constraint referral_financial_settings_minimum_positive
    check (minimum_payout_lamports > 0),
  constraint referral_financial_settings_monday
    check (weekly_payout_iso_weekday = 1),
  constraint referral_financial_settings_utc
    check (payout_timezone = 'UTC'),
  constraint referral_financial_settings_cluster_program_unique
    unique (cluster, program_id)
);

insert into public.referral_financial_settings (
  cluster,
  program_id,
  official_creator_wallets,
  commissions_enabled
) values
  (
    'devnet',
    'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    array['2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y']::text[],
    false
  ),
  (
    'mainnet-beta',
    'DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ',
    array['2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y']::text[],
    false
  );

create table public.referral_payout_batches (
  id                       uuid primary key default gen_random_uuid(),
  cluster                  text not null references public.referral_financial_settings(cluster),
  period_start             timestamptz not null,
  period_end               timestamptz not null,
  scheduled_payout_date    date not null,
  status                   text not null default 'draft',
  total_lamports           bigint not null default 0,
  payout_count             integer not null default 0,
  minimum_payout_lamports  bigint not null,
  approved_by              text,
  approved_at              timestamptz,
  created_by               text not null,
  created_at               timestamptz not null default now(),
  completed_at             timestamptz,
  constraint referral_payout_batches_period_valid
    check (period_end > period_start),
  constraint referral_payout_batches_monday
    check (extract(isodow from scheduled_payout_date) = 1),
  constraint referral_payout_batches_weekly_utc_window
    check (
      period_end = (scheduled_payout_date::timestamp at time zone 'UTC')
      and period_start = period_end - interval '7 days'
    ),
  constraint referral_payout_batches_status_valid
    check (status in ('draft', 'approved', 'processing', 'completed', 'partial', 'failed', 'cancelled')),
  constraint referral_payout_batches_total_nonnegative
    check (total_lamports >= 0),
  constraint referral_payout_batches_count_nonnegative
    check (payout_count >= 0),
  constraint referral_payout_batches_minimum_positive
    check (minimum_payout_lamports > 0),
  constraint referral_payout_batches_creator_nonempty
    check (btrim(created_by) <> ''),
  constraint referral_payout_batches_approval_consistent
    check (
      (status = 'draft' and approved_by is null and approved_at is null)
      or
      (status <> 'draft' and approved_by is not null and btrim(approved_by) <> '' and approved_at is not null)
    ),
  constraint referral_payout_batches_completion_consistent
    check (
      (status in ('completed', 'partial', 'failed', 'cancelled') and completed_at is not null)
      or
      (status not in ('completed', 'partial', 'failed', 'cancelled') and completed_at is null)
    ),
  constraint referral_payout_batches_period_unique
    unique (cluster, period_start, period_end)
);

create table public.referral_payouts (
  id                       uuid primary key default gen_random_uuid(),
  batch_id                 uuid not null references public.referral_payout_batches(id),
  referrer_wallet          text not null,
  amount_lamports          bigint not null,
  status                   text not null default 'pending',
  transaction_signature    text,
  blockhash                text,
  last_valid_block_height  bigint,
  confirmation_slot        bigint,
  confirmed_at             timestamptz,
  attempt_count            integer not null default 0,
  error_details            jsonb,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint referral_payouts_referrer_nonempty
    check (btrim(referrer_wallet) <> ''),
  constraint referral_payouts_amount_positive
    check (amount_lamports > 0),
  constraint referral_payouts_status_valid
    check (status in ('pending', 'approved', 'processing', 'confirmed', 'failed', 'uncertain')),
  constraint referral_payouts_attempt_nonnegative
    check (attempt_count >= 0),
  constraint referral_payouts_block_height_nonnegative
    check (last_valid_block_height is null or last_valid_block_height >= 0),
  constraint referral_payouts_confirmation_slot_nonnegative
    check (confirmation_slot is null or confirmation_slot >= 0),
  constraint referral_payouts_submission_consistent
    check (
      status not in ('processing', 'uncertain', 'confirmed')
      or (
        transaction_signature is not null and btrim(transaction_signature) <> ''
        and blockhash is not null and btrim(blockhash) <> ''
        and last_valid_block_height is not null
        and attempt_count > 0
      )
    ),
  constraint referral_payouts_unsubmitted_consistent
    check (
      status not in ('pending', 'approved')
      or (
        transaction_signature is null and blockhash is null
        and last_valid_block_height is null and attempt_count = 0
      )
    ),
  constraint referral_payouts_confirmation_consistent
    check (
      (status = 'confirmed' and confirmation_slot is not null and confirmed_at is not null)
      or
      (status <> 'confirmed' and confirmation_slot is null and confirmed_at is null)
    ),
  constraint referral_payouts_batch_referrer_unique
    unique (batch_id, referrer_wallet)
);

create unique index referral_payouts_transaction_signature_key
  on public.referral_payouts (transaction_signature)
  where transaction_signature is not null;

create table public.referral_commissions (
  id                       uuid primary key default gen_random_uuid(),
  cluster                  text not null references public.referral_financial_settings(cluster),
  program_id               text not null,
  trade_signature          text not null,
  event_index              integer not null,
  fee_source               text not null,
  referrer_wallet          text not null,
  referred_wallet          text not null,
  market_address           text not null,
  market_creator           text not null,
  is_official              boolean not null,
  is_buy                   boolean not null,
  eligible_fee_lamports    bigint not null,
  commission_bps           integer not null,
  commission_lamports      bigint not null,
  status                   text not null,
  trade_slot               bigint not null,
  trade_finalized_at       timestamptz not null,
  settlement_signature     text,
  settled_at               timestamptz,
  payout_id                uuid references public.referral_payouts(id),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint referral_commissions_source_key
    unique (cluster, program_id, trade_signature, event_index, fee_source),
  constraint referral_commissions_configured_program_fk
    foreign key (cluster, program_id)
    references public.referral_financial_settings(cluster, program_id),
  constraint referral_commissions_source_identifiers_nonempty
    check (
      btrim(cluster) <> '' and btrim(program_id) <> '' and btrim(trade_signature) <> ''
      and btrim(referrer_wallet) <> '' and btrim(referred_wallet) <> ''
      and btrim(market_address) <> '' and btrim(market_creator) <> ''
    ),
  constraint referral_commissions_event_index_nonnegative
    check (event_index >= 0),
  constraint referral_commissions_fee_source_valid
    check (fee_source in ('platform', 'official_creator')),
  constraint referral_commissions_official_source_consistent
    check (fee_source <> 'official_creator' or is_official),
  constraint referral_commissions_fee_nonnegative
    check (eligible_fee_lamports >= 0),
  constraint referral_commissions_bps_range
    check (commission_bps between 1 and 10000),
  constraint referral_commissions_amount_nonnegative
    check (commission_lamports >= 0),
  constraint referral_commissions_amount_exact
    check (
      commission_lamports = trunc(
        eligible_fee_lamports::numeric * commission_bps::numeric / 10000::numeric
      )::bigint
    ),
  constraint referral_commissions_status_valid
    check (status in ('pending', 'available', 'reserved', 'paid', 'cancelled')),
  constraint referral_commissions_trade_slot_nonnegative
    check (trade_slot >= 0),
  constraint referral_commissions_payout_consistent
    check (
      (status in ('reserved', 'paid') and payout_id is not null)
      or
      (status not in ('reserved', 'paid') and payout_id is null)
    ),
  constraint referral_commissions_platform_settlement_consistent
    check (
      fee_source <> 'platform'
      or (settlement_signature is null and settled_at = trade_finalized_at)
    ),
  constraint referral_commissions_creator_settlement_consistent
    check (
      fee_source <> 'official_creator'
      or status not in ('available', 'reserved', 'paid')
      or (
        settlement_signature is not null and btrim(settlement_signature) <> ''
        and settled_at is not null
      )
    )
);

create table public.referral_payout_audit (
  id               uuid primary key default gen_random_uuid(),
  batch_id         uuid references public.referral_payout_batches(id),
  payout_id        uuid references public.referral_payouts(id),
  actor            text not null,
  action           text not null,
  previous_status  text,
  new_status       text,
  metadata         jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  constraint referral_payout_audit_target_present
    check (batch_id is not null or payout_id is not null),
  constraint referral_payout_audit_actor_nonempty
    check (btrim(actor) <> ''),
  constraint referral_payout_audit_action_nonempty
    check (btrim(action) <> ''),
  constraint referral_payout_audit_metadata_object
    check (jsonb_typeof(metadata) = 'object')
);

create index referral_commissions_referrer_status_idx
  on public.referral_commissions (referrer_wallet, status, trade_finalized_at);
create index referral_commissions_market_source_status_idx
  on public.referral_commissions (cluster, program_id, market_address, fee_source, status);
create index referral_commissions_payout_idx
  on public.referral_commissions (payout_id) where payout_id is not null;
create index referral_commissions_trade_slot_idx
  on public.referral_commissions (cluster, program_id, trade_slot);
create index referral_commissions_settlement_signature_idx
  on public.referral_commissions (settlement_signature) where settlement_signature is not null;
create index referral_payout_batches_schedule_status_idx
  on public.referral_payout_batches (scheduled_payout_date, status);
create index referral_payouts_referrer_status_idx
  on public.referral_payouts (referrer_wallet, status, created_at);
create index referral_payouts_batch_status_idx
  on public.referral_payouts (batch_id, status);
create index referral_payout_audit_batch_idx
  on public.referral_payout_audit (batch_id, created_at);
create index referral_payout_audit_payout_idx
  on public.referral_payout_audit (payout_id, created_at);

-- Exact arithmetic helper. Numeric multiplication avoids bigint overflow;
-- the final cast is safe whenever the resulting commission fits bigint.
create function public.referral_calculate_commission_lamports(
  eligible_fee_lamports_in bigint,
  commission_bps_in integer
)
returns bigint
language plpgsql
immutable
strict
set search_path = pg_catalog, public
as $function$
begin
  if eligible_fee_lamports_in < 0 then
    raise exception 'eligible fee lamports cannot be negative';
  end if;
  if commission_bps_in < 1 or commission_bps_in > 10000 then
    raise exception 'commission basis points must be between 1 and 10000';
  end if;
  return trunc(
    eligible_fee_lamports_in::numeric * commission_bps_in::numeric / 10000::numeric
  )::bigint;
end;
$function$;

create function public.referral_touch_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  new.updated_at := now();
  return new;
end;
$function$;

create trigger referral_financial_settings_touch_updated_at
before update on public.referral_financial_settings
for each row execute function public.referral_touch_updated_at();

create trigger referral_payouts_touch_updated_at
before update on public.referral_payouts
for each row execute function public.referral_touch_updated_at();

create trigger referral_commissions_touch_updated_at
before update on public.referral_commissions
for each row execute function public.referral_touch_updated_at();

create function public.referral_protect_batch_financial_fields()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  if old.status <> 'draft' and (
    new.cluster is distinct from old.cluster
    or new.period_start is distinct from old.period_start
    or new.period_end is distinct from old.period_end
    or new.scheduled_payout_date is distinct from old.scheduled_payout_date
    or new.total_lamports is distinct from old.total_lamports
    or new.payout_count is distinct from old.payout_count
    or new.minimum_payout_lamports is distinct from old.minimum_payout_lamports
  ) then
    raise exception 'approved payout batch financial fields are immutable';
  end if;
  return new;
end;
$function$;

create trigger referral_payout_batches_protect_financial_fields
before update on public.referral_payout_batches
for each row execute function public.referral_protect_batch_financial_fields();

create function public.referral_protect_payout_financial_fields()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  if old.status <> 'pending' and (
    new.batch_id is distinct from old.batch_id
    or new.referrer_wallet is distinct from old.referrer_wallet
    or new.amount_lamports is distinct from old.amount_lamports
  ) then
    raise exception 'approved payout financial fields are immutable';
  end if;
  return new;
end;
$function$;

create trigger referral_payouts_protect_financial_fields
before update on public.referral_payouts
for each row execute function public.referral_protect_payout_financial_fields();

-- Audit rows are immutable even for roles that bypass RLS or later receive
-- broader table privileges. INSERT remains available to accounting functions.
create function public.referral_reject_payout_audit_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '42501',
    message = 'referral payout audit rows are append-only';
end;
$function$;

create trigger referral_payout_audit_reject_update_delete
before update or delete on public.referral_payout_audit
for each row execute function public.referral_reject_payout_audit_mutation();

create trigger referral_payout_audit_reject_truncate
before truncate on public.referral_payout_audit
for each statement execute function public.referral_reject_payout_audit_mutation();

-- Future finalized-event ingestion entry point. It derives official status
-- from the isolated cluster settings, enforces explicit activation, and
-- returns the existing row for an exact replay. A replay with different
-- accounting data is rejected.
create function public.referral_insert_verified_commission(
  cluster_in text,
  program_id_in text,
  trade_signature_in text,
  event_index_in integer,
  fee_source_in text,
  referrer_wallet_in text,
  referred_wallet_in text,
  market_address_in text,
  market_creator_in text,
  is_buy_in boolean,
  eligible_fee_lamports_in bigint,
  trade_slot_in bigint,
  trade_finalized_at_in timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  settings_row public.referral_financial_settings;
  existing_row public.referral_commissions;
  inserted_id uuid;
  official_market boolean;
  calculated_commission bigint;
  initial_status text;
begin
  select * into settings_row
  from public.referral_financial_settings
  where cluster = cluster_in;

  if not found then
    raise exception 'unknown referral financial cluster: %', cluster_in;
  end if;
  if not settings_row.commissions_enabled then
    raise exception 'referral commissions are disabled for cluster %', cluster_in;
  end if;
  if settings_row.activation_at is null and settings_row.activation_slot is null then
    raise exception 'referral commission activation point is not configured';
  end if;
  if program_id_in is distinct from settings_row.program_id then
    raise exception 'program id does not match referral financial settings';
  end if;
  if settings_row.activation_at is not null and trade_finalized_at_in < settings_row.activation_at then
    raise exception 'trade predates referral financial timestamp activation';
  end if;
  if settings_row.activation_slot is not null and trade_slot_in < settings_row.activation_slot then
    raise exception 'trade predates referral financial slot activation';
  end if;

  official_market := market_creator_in = any(settings_row.official_creator_wallets);
  if fee_source_in = 'official_creator' and not official_market then
    raise exception 'official creator fee supplied for a non-official market';
  end if;

  calculated_commission := public.referral_calculate_commission_lamports(
    eligible_fee_lamports_in,
    settings_row.commission_bps
  );
  initial_status := case when fee_source_in = 'platform' then 'available' else 'pending' end;

  insert into public.referral_commissions (
    cluster, program_id, trade_signature, event_index, fee_source,
    referrer_wallet, referred_wallet, market_address, market_creator,
    is_official, is_buy, eligible_fee_lamports, commission_bps,
    commission_lamports, status, trade_slot, trade_finalized_at, settled_at
  ) values (
    cluster_in, program_id_in, trade_signature_in, event_index_in, fee_source_in,
    referrer_wallet_in, referred_wallet_in, market_address_in, market_creator_in,
    official_market, is_buy_in, eligible_fee_lamports_in, settings_row.commission_bps,
    calculated_commission, initial_status, trade_slot_in, trade_finalized_at_in,
    case when fee_source_in = 'platform' then trade_finalized_at_in else null end
  )
  on conflict on constraint referral_commissions_source_key do nothing
  returning id into inserted_id;

  if inserted_id is not null then
    return inserted_id;
  end if;

  select * into strict existing_row
  from public.referral_commissions
  where cluster = cluster_in
    and program_id = program_id_in
    and trade_signature = trade_signature_in
    and event_index = event_index_in
    and fee_source = fee_source_in;

  if existing_row.referrer_wallet is distinct from referrer_wallet_in
    or existing_row.referred_wallet is distinct from referred_wallet_in
    or existing_row.market_address is distinct from market_address_in
    or existing_row.market_creator is distinct from market_creator_in
    or existing_row.is_official is distinct from official_market
    or existing_row.is_buy is distinct from is_buy_in
    or existing_row.eligible_fee_lamports is distinct from eligible_fee_lamports_in
    or existing_row.commission_bps is distinct from settings_row.commission_bps
    or existing_row.commission_lamports is distinct from calculated_commission
    or existing_row.trade_slot is distinct from trade_slot_in
    or existing_row.trade_finalized_at is distinct from trade_finalized_at_in
  then
    raise exception 'conflicting replay for referral commission source event';
  end if;

  return existing_row.id;
end;
$function$;

create function public.referral_transition_commission(
  commission_id_in uuid,
  expected_status_in text,
  new_status_in text,
  payout_id_in uuid default null,
  settlement_signature_in text default null,
  settled_at_in timestamptz default null
)
returns public.referral_commissions
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  commission_row public.referral_commissions;
  payout_row public.referral_payouts;
  transition_allowed boolean := false;
begin
  select * into commission_row
  from public.referral_commissions
  where id = commission_id_in
  for update;

  if not found then raise exception 'referral commission not found'; end if;
  if commission_row.status is distinct from expected_status_in then
    raise exception 'referral commission status changed concurrently';
  end if;

  transition_allowed :=
    (commission_row.status = 'pending' and new_status_in in ('available', 'cancelled'))
    or (commission_row.status = 'available' and new_status_in in ('reserved', 'cancelled'))
    or (commission_row.status = 'reserved' and new_status_in in ('available', 'paid'));
  if not transition_allowed then
    raise exception 'invalid referral commission transition: % -> %', commission_row.status, new_status_in;
  end if;

  if new_status_in = 'reserved' then
    if payout_id_in is null then raise exception 'reservation requires a payout'; end if;
    select * into payout_row from public.referral_payouts where id = payout_id_in for update;
    if not found or payout_row.referrer_wallet <> commission_row.referrer_wallet then
      raise exception 'reservation payout does not belong to the commission referrer';
    end if;
  elsif new_status_in = 'paid' then
    if commission_row.payout_id is null then raise exception 'paid commission requires its reserved payout'; end if;
    select * into payout_row from public.referral_payouts where id = commission_row.payout_id for update;
    if not found or payout_row.status <> 'confirmed' then
      raise exception 'commission cannot be paid before payout confirmation';
    end if;
  end if;

  update public.referral_commissions
  set status = new_status_in,
      payout_id = case
        when new_status_in = 'reserved' then payout_id_in
        when new_status_in = 'paid' then commission_row.payout_id
        else null
      end,
      settlement_signature = coalesce(settlement_signature_in, commission_row.settlement_signature),
      settled_at = coalesce(settled_at_in, commission_row.settled_at)
  where id = commission_id_in
  returning * into commission_row;

  return commission_row;
end;
$function$;

create function public.referral_settle_official_creator_commissions(
  cluster_in text,
  program_id_in text,
  market_address_in text,
  settlement_signature_in text,
  claimed_fee_lamports_in bigint,
  settled_at_in timestamptz
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  pending_total numeric;
  updated_count integer;
begin
  if btrim(coalesce(settlement_signature_in, '')) = '' then
    raise exception 'creator fee settlement signature is required';
  end if;
  if claimed_fee_lamports_in <= 0 then raise exception 'claimed fee must be positive'; end if;

  perform 1
  from public.referral_commissions
  where cluster = cluster_in and program_id = program_id_in
    and market_address = market_address_in and fee_source = 'official_creator'
    and status = 'pending'
  for update;

  select coalesce(sum(eligible_fee_lamports::numeric), 0)
  into pending_total
  from public.referral_commissions
  where cluster = cluster_in and program_id = program_id_in
    and market_address = market_address_in and fee_source = 'official_creator'
    and status = 'pending';

  -- The on-chain claim includes creator fees from referred and non-referred
  -- traders. The commission ledger intentionally contains only attributed
  -- trades, so its pending subset must not exceed the verified total receipt.
  if pending_total > claimed_fee_lamports_in::numeric then
    raise exception 'pending attributed creator fees exceed the verified creator fee receipt';
  end if;

  update public.referral_commissions
  set status = 'available', settlement_signature = settlement_signature_in, settled_at = settled_at_in
  where cluster = cluster_in and program_id = program_id_in
    and market_address = market_address_in and fee_source = 'official_creator'
    and status = 'pending';
  get diagnostics updated_count = row_count;
  return updated_count;
end;
$function$;

create function public.referral_cancel_official_creator_commissions(
  cluster_in text,
  program_id_in text,
  market_address_in text
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  updated_count integer;
begin
  update public.referral_commissions
  set status = 'cancelled'
  where cluster = cluster_in and program_id = program_id_in
    and market_address = market_address_in and fee_source = 'official_creator'
    and status = 'pending';
  get diagnostics updated_count = row_count;
  return updated_count;
end;
$function$;

create function public.referral_prepare_weekly_payout_batch(
  cluster_in text,
  period_start_in timestamptz,
  period_end_in timestamptz,
  scheduled_payout_date_in date,
  actor_in text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  settings_row public.referral_financial_settings;
  batch_id_out uuid;
begin
  if period_end_in <= period_start_in then raise exception 'invalid payout period'; end if;
  if extract(isodow from scheduled_payout_date_in) <> 1 then raise exception 'payout date must be Monday UTC'; end if;
  if btrim(coalesce(actor_in, '')) = '' then raise exception 'batch actor is required'; end if;

  select * into strict settings_row
  from public.referral_financial_settings where cluster = cluster_in;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral-payout:' || cluster_in, 0));

  insert into public.referral_payout_batches (
    cluster, period_start, period_end, scheduled_payout_date,
    minimum_payout_lamports, created_by
  ) values (
    cluster_in, period_start_in, period_end_in, scheduled_payout_date_in,
    settings_row.minimum_payout_lamports, actor_in
  ) returning id into batch_id_out;

  insert into public.referral_payouts (batch_id, referrer_wallet, amount_lamports)
  select batch_id_out, referrer_wallet, sum(commission_lamports)::bigint
  from public.referral_commissions
  where cluster = cluster_in and status = 'available' and payout_id is null
    and trade_finalized_at < period_end_in
  group by referrer_wallet
  having sum(commission_lamports::numeric) >= settings_row.minimum_payout_lamports::numeric;

  update public.referral_commissions as commission
  set status = 'reserved', payout_id = payout.id
  from public.referral_payouts as payout
  where payout.batch_id = batch_id_out
    and commission.cluster = cluster_in
    and commission.referrer_wallet = payout.referrer_wallet
    and commission.status = 'available'
    and commission.payout_id is null
    and commission.trade_finalized_at < period_end_in;

  update public.referral_payout_batches as batch
  set total_lamports = totals.total_lamports,
      payout_count = totals.payout_count
  from (
    select coalesce(sum(amount_lamports), 0)::bigint as total_lamports,
           count(*)::integer as payout_count
    from public.referral_payouts where batch_id = batch_id_out
  ) as totals
  where batch.id = batch_id_out;

  insert into public.referral_payout_audit (batch_id, actor, action, new_status, metadata)
  values (
    batch_id_out, actor_in, 'batch_prepared', 'draft',
    jsonb_build_object('timezone', 'UTC', 'scheduled_payout_date', scheduled_payout_date_in)
  );

  return batch_id_out;
end;
$function$;

create function public.referral_approve_payout_batch(batch_id_in uuid, actor_in text)
returns public.referral_payout_batches
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  batch_row public.referral_payout_batches;
begin
  if btrim(coalesce(actor_in, '')) = '' then raise exception 'approval actor is required'; end if;
  select * into batch_row from public.referral_payout_batches where id = batch_id_in for update;
  if not found then raise exception 'payout batch not found'; end if;
  if batch_row.status <> 'draft' then raise exception 'only a draft payout batch can be approved'; end if;

  update public.referral_payout_batches
  set status = 'approved', approved_by = actor_in, approved_at = now()
  where id = batch_id_in returning * into batch_row;
  update public.referral_payouts set status = 'approved'
  where batch_id = batch_id_in and status = 'pending';
  insert into public.referral_payout_audit (batch_id, actor, action, previous_status, new_status)
  values (batch_id_in, actor_in, 'batch_approved', 'draft', 'approved');
  return batch_row;
end;
$function$;

create function public.referral_cancel_payout_batch(batch_id_in uuid, actor_in text, reason_in text)
returns public.referral_payout_batches
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  batch_row public.referral_payout_batches;
  prior_status text;
begin
  if btrim(coalesce(actor_in, '')) = '' then raise exception 'cancellation actor is required'; end if;
  if btrim(coalesce(reason_in, '')) = '' then raise exception 'cancellation reason is required'; end if;
  select * into batch_row from public.referral_payout_batches where id = batch_id_in for update;
  if not found then raise exception 'payout batch not found'; end if;
  if batch_row.status not in ('draft', 'approved') then
    raise exception 'processing or terminal payout batch cannot be cancelled';
  end if;
  prior_status := batch_row.status;

  update public.referral_commissions
  set status = 'available', payout_id = null
  where payout_id in (select id from public.referral_payouts where batch_id = batch_id_in)
    and status = 'reserved';
  update public.referral_payouts
  set status = 'failed', error_details = jsonb_build_object('reason', reason_in, 'kind', 'batch_cancelled')
  where batch_id = batch_id_in and status in ('pending', 'approved');
  update public.referral_payout_batches
  set status = 'cancelled', approved_by = coalesce(approved_by, actor_in),
      approved_at = coalesce(approved_at, now()), completed_at = now()
  where id = batch_id_in returning * into batch_row;
  insert into public.referral_payout_audit (
    batch_id, actor, action, previous_status, new_status, metadata
  ) values (
    batch_id_in, actor_in, 'batch_cancelled', prior_status, 'cancelled',
    jsonb_build_object('reason', reason_in)
  );
  return batch_row;
end;
$function$;

create function public.referral_transition_payout(
  payout_id_in uuid,
  expected_status_in text,
  new_status_in text,
  actor_in text,
  transaction_signature_in text default null,
  blockhash_in text default null,
  last_valid_block_height_in bigint default null,
  confirmation_slot_in bigint default null,
  confirmed_at_in timestamptz default null,
  error_details_in jsonb default null
)
returns public.referral_payouts
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  payout_row public.referral_payouts;
  transition_allowed boolean := false;
  unfinished_count integer;
  confirmed_count integer;
  failed_count integer;
begin
  if btrim(coalesce(actor_in, '')) = '' then raise exception 'payout actor is required'; end if;
  select * into payout_row from public.referral_payouts where id = payout_id_in for update;
  if not found then raise exception 'payout not found'; end if;
  if payout_row.status is distinct from expected_status_in then
    raise exception 'payout status changed concurrently';
  end if;

  transition_allowed :=
    (payout_row.status = 'pending' and new_status_in in ('approved', 'failed'))
    or (payout_row.status = 'approved' and new_status_in in ('processing', 'failed'))
    or (payout_row.status = 'processing' and new_status_in in ('confirmed', 'failed', 'uncertain'))
    or (payout_row.status = 'uncertain' and new_status_in in ('processing', 'confirmed', 'failed'));
  if not transition_allowed then
    raise exception 'invalid referral payout transition: % -> %', payout_row.status, new_status_in;
  end if;

  if new_status_in in ('processing', 'confirmed', 'uncertain') and (
    btrim(coalesce(transaction_signature_in, payout_row.transaction_signature, '')) = ''
    or btrim(coalesce(blockhash_in, payout_row.blockhash, '')) = ''
    or coalesce(last_valid_block_height_in, payout_row.last_valid_block_height) is null
  ) then
    raise exception 'submitted payout requires persisted signature, blockhash and last valid block height';
  end if;
  if new_status_in = 'confirmed' and (
    coalesce(confirmation_slot_in, payout_row.confirmation_slot) is null
    or coalesce(confirmed_at_in, payout_row.confirmed_at) is null
  ) then
    raise exception 'confirmed payout requires confirmation slot and timestamp';
  end if;
  if payout_row.transaction_signature is not null
    and transaction_signature_in is not null
    and payout_row.transaction_signature <> transaction_signature_in
  then
    raise exception 'an uncertain payout signature cannot be replaced';
  end if;

  update public.referral_payouts
  set status = new_status_in,
      transaction_signature = coalesce(transaction_signature_in, transaction_signature),
      blockhash = coalesce(blockhash_in, blockhash),
      last_valid_block_height = coalesce(last_valid_block_height_in, last_valid_block_height),
      confirmation_slot = case when new_status_in = 'confirmed' then coalesce(confirmation_slot_in, confirmation_slot) else null end,
      confirmed_at = case when new_status_in = 'confirmed' then coalesce(confirmed_at_in, confirmed_at) else null end,
      attempt_count = attempt_count + case when new_status_in = 'processing' then 1 else 0 end,
      error_details = error_details_in
  where id = payout_id_in returning * into payout_row;

  if new_status_in = 'confirmed' then
    update public.referral_commissions set status = 'paid'
    where payout_id = payout_id_in and status = 'reserved';
  end if;

  insert into public.referral_payout_audit (
    batch_id, payout_id, actor, action, previous_status, new_status, metadata
  ) values (
    payout_row.batch_id, payout_id_in, actor_in, 'payout_status_changed',
    expected_status_in, new_status_in, coalesce(error_details_in, '{}'::jsonb)
  );

  select count(*) filter (where status not in ('confirmed', 'failed')),
         count(*) filter (where status = 'confirmed'),
         count(*) filter (where status = 'failed')
  into unfinished_count, confirmed_count, failed_count
  from public.referral_payouts where batch_id = payout_row.batch_id;

  if unfinished_count = 0 then
    update public.referral_payout_batches
    set status = case
          when confirmed_count > 0 and failed_count = 0 then 'completed'
          when confirmed_count > 0 and failed_count > 0 then 'partial'
          else 'failed'
        end,
        completed_at = now()
    where id = payout_row.batch_id and status in ('approved', 'processing');
  elsif new_status_in in ('processing', 'uncertain') then
    update public.referral_payout_batches set status = 'processing'
    where id = payout_row.batch_id and status = 'approved';
  end if;

  return payout_row;
end;
$function$;

-- Private-by-default financial tables. No public policies are created.
alter table public.referral_financial_settings enable row level security;
alter table public.referral_commissions enable row level security;
alter table public.referral_payout_batches enable row level security;
alter table public.referral_payouts enable row level security;
alter table public.referral_payout_audit enable row level security;

revoke all on table public.referral_financial_settings from public, anon, authenticated;
revoke all on table public.referral_commissions from public, anon, authenticated;
revoke all on table public.referral_payout_batches from public, anon, authenticated;
revoke all on table public.referral_payouts from public, anon, authenticated;
revoke all on table public.referral_payout_audit from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public.referral_financial_settings to service_role;
grant select, insert, update, delete on table public.referral_commissions to service_role;
grant select, insert, update, delete on table public.referral_payout_batches to service_role;
grant select, insert, update, delete on table public.referral_payouts to service_role;
grant select, insert on table public.referral_payout_audit to service_role;

revoke all on function public.referral_calculate_commission_lamports(bigint, integer) from public, anon, authenticated;
revoke all on function public.referral_touch_updated_at() from public, anon, authenticated;
revoke all on function public.referral_protect_batch_financial_fields() from public, anon, authenticated;
revoke all on function public.referral_protect_payout_financial_fields() from public, anon, authenticated;
revoke all on function public.referral_reject_payout_audit_mutation() from public, anon, authenticated, service_role;
revoke all on function public.referral_insert_verified_commission(text, text, text, integer, text, text, text, text, text, boolean, bigint, bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.referral_transition_commission(uuid, text, text, uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.referral_settle_official_creator_commissions(text, text, text, text, bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.referral_cancel_official_creator_commissions(text, text, text) from public, anon, authenticated;
revoke all on function public.referral_prepare_weekly_payout_batch(text, timestamptz, timestamptz, date, text) from public, anon, authenticated;
revoke all on function public.referral_approve_payout_batch(uuid, text) from public, anon, authenticated;
revoke all on function public.referral_cancel_payout_batch(uuid, text, text) from public, anon, authenticated;
revoke all on function public.referral_transition_payout(uuid, text, text, text, text, text, bigint, bigint, timestamptz, jsonb) from public, anon, authenticated;

grant execute on function public.referral_calculate_commission_lamports(bigint, integer) to service_role;
grant execute on function public.referral_insert_verified_commission(text, text, text, integer, text, text, text, text, text, boolean, bigint, bigint, timestamptz) to service_role;
grant execute on function public.referral_transition_commission(uuid, text, text, uuid, text, timestamptz) to service_role;
grant execute on function public.referral_settle_official_creator_commissions(text, text, text, text, bigint, timestamptz) to service_role;
grant execute on function public.referral_cancel_official_creator_commissions(text, text, text) to service_role;
grant execute on function public.referral_prepare_weekly_payout_batch(text, timestamptz, timestamptz, date, text) to service_role;
grant execute on function public.referral_approve_payout_batch(uuid, text) to service_role;
grant execute on function public.referral_cancel_payout_batch(uuid, text, text) to service_role;
grant execute on function public.referral_transition_payout(uuid, text, text, text, text, text, bigint, bigint, timestamptz, jsonb) to service_role;

commit;
