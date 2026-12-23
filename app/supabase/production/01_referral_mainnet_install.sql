-- MAINNET PROFILE; manual operator approval required. NO activation or DEV data.
begin;
set local lock_timeout='5s';
do $approval$
declare approved_project text := null;
begin
  if approved_project is distinct from 'lrzxrciozsujfpxbazmq' then raise exception 'explicit PROD project approval required'; end if;
  if current_user<>'postgres' or to_regclass('public.referral_financial_settings') is not null then raise exception 'fresh financial schema and postgres owner required'; end if;
end $approval$;

-- SOURCE: 20261015_referral_financial_foundation.sql
-- =====================================================================
-- Referral commissions Phase A — additive accounting foundation
-- =====================================================================
-- New objects only. This migration does not alter legacy referrals,
-- transactions, Fun Points, market, Play, or application objects.
-- Financial activation is deliberately disabled by default.
-- =====================================================================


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



-- SOURCE: 20261017_referral_payout_audit_append_only.sql
-- =====================================================================
-- Referral Phase A — enforce append-only payout audit rows
-- =====================================================================
-- Additive DEV patch for an already-applied
-- 20261015_referral_financial_foundation.sql migration.
-- This patch touches only public.referral_payout_audit and the new
-- referral-specific function/triggers defined below.
-- =====================================================================


create or replace function public.referral_reject_payout_audit_mutation()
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

do $install_referral_payout_audit_triggers$
begin
  if not exists (
    select 1
    from pg_catalog.pg_trigger
    where tgrelid = 'public.referral_payout_audit'::regclass
      and tgname = 'referral_payout_audit_reject_update_delete'
      and not tgisinternal
  ) then
    execute $trigger$
      create trigger referral_payout_audit_reject_update_delete
      before update or delete on public.referral_payout_audit
      for each row execute function public.referral_reject_payout_audit_mutation()
    $trigger$;
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_trigger
    where tgrelid = 'public.referral_payout_audit'::regclass
      and tgname = 'referral_payout_audit_reject_truncate'
      and not tgisinternal
  ) then
    execute $trigger$
      create trigger referral_payout_audit_reject_truncate
      before truncate on public.referral_payout_audit
      for each statement execute function public.referral_reject_payout_audit_mutation()
    $trigger$;
  end if;
end;
$install_referral_payout_audit_triggers$;

revoke all on table public.referral_payout_audit
  from public, anon, authenticated, service_role;
grant select, insert on table public.referral_payout_audit to service_role;

revoke all on function public.referral_reject_payout_audit_mutation()
  from public, anon, authenticated, service_role;



-- SOURCE: 20261017_referral_indexer_foundation.sql
-- Referral Phase B: isolated indexer durability and verified attribution gate.
-- No legacy object is referenced or modified.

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



-- SOURCE: 20261018_referral_identity_attribution.sql
-- Phase C.2.1. No legacy authentication, referral, rewards, or trading objects are modified.
-- Requires Phase A, its append-only audit patch, and Phase B. Activation is not changed.

-- A separate attestor capability is mandatory: the indexer's service_role cannot mint identities/proofs.
do $roles$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'referral_attribution_verifier') then
    create role referral_attribution_verifier nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
  elsif exists (select 1 from pg_catalog.pg_roles where rolname = 'referral_attribution_verifier'
    and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolcanlogin or rolinherit)) then
    raise exception 'unsafe existing financial verifier role';
  end if;
  if pg_catalog.pg_has_role('service_role','referral_attribution_verifier','MEMBER')
    or pg_catalog.pg_has_role('anon','referral_attribution_verifier','MEMBER')
    or pg_catalog.pg_has_role('authenticated','referral_attribution_verifier','MEMBER') then
    raise exception 'untrusted role inherits the financial verifier capability';
  end if;
end;
$roles$;
-- Supabase PostgREST may assume ONLY this newly introduced role using an operator-provisioned JWT.
-- Never grant this role to service_role, anon, or authenticated.
-- No JWT capability: dedicated financial PostgreSQL LOGIN only.
do $no_jwt$ begin
  if pg_has_role('authenticator','referral_attribution_verifier','MEMBER') then raise exception 'unexpected existing JWT verifier membership'; end if;
end $no_jwt$;
grant usage on schema public to referral_attribution_verifier;

create table public.referral_financial_identities (
  did text primary key check (did like 'did:privy:%' and char_length(did) <= 200),
  environment text not null check (environment ~ '^[a-z0-9-]{1,40}$'),
  created_at timestamptz not null default clock_timestamp()
);
create table public.referral_financial_wallets (
  wallet text primary key check (wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  did text not null references public.referral_financial_identities(did),
  created_at timestamptz not null default clock_timestamp(),
  unique (wallet, did)
);
create table public.referral_wallet_proofs (
  id uuid primary key default gen_random_uuid(),
  wallet text not null references public.referral_financial_wallets(wallet),
  proof_type text not null check (proof_type in ('privy_embedded', 'ed25519_challenge')),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  verified_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz check (revoked_at is null or revoked_at >= verified_at)
);
create unique index referral_wallet_proofs_active_key on public.referral_wallet_proofs(wallet) where revoked_at is null;
create table public.referral_financial_invites (
  code text primary key check (code ~ '^[a-f0-9]{32}$'),
  did text not null unique references public.referral_financial_identities(did),
  payout_wallet text not null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (payout_wallet, did) references public.referral_financial_wallets(wallet, did)
);
create table public.referral_financial_captures (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  code text not null references public.referral_financial_invites(code),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp() + interval '30 days',
  check (expires_at > created_at and expires_at <= created_at + interval '30 days 1 second')
);
create table public.referral_financial_relationships (
  referred_did text primary key references public.referral_financial_identities(did),
  referrer_did text not null references public.referral_financial_identities(did),
  referrer_wallet text not null,
  capture_hash text not null references public.referral_financial_captures(token_hash),
  assigned_at timestamptz not null default clock_timestamp(),
  check (referred_did <> referrer_did),
  foreign key (referrer_wallet, referrer_did) references public.referral_financial_wallets(wallet, did)
);
create table public.referral_wallet_challenges (
  id uuid primary key,
  did text not null references public.referral_financial_identities(did),
  wallet text not null check (wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  nonce text not null unique check (nonce ~ '^[a-f0-9]{64}$'),
  domain text not null check (domain = 'https://funmarket.app'),
  environment text not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp() + interval '5 minutes',
  consumed_at timestamptz,
  check (consumed_at is null or consumed_at >= created_at)
);
create table public.referral_attribution_clusters (
  cluster text primary key references public.referral_financial_settings(cluster),
  -- Must be independently provisioned by an operator. NULL fails closed.
  expected_genesis text check (expected_genesis is null or btrim(expected_genesis) <> '')
);
insert into public.referral_attribution_clusters(cluster) values ('mainnet-beta');
create table public.referral_wallet_eligibility (
  id uuid primary key default gen_random_uuid(),
  cluster text not null references public.referral_attribution_clusters(cluster),
  wallet text not null references public.referral_financial_wallets(wallet),
  proof_id uuid not null references public.referral_wallet_proofs(id),
  referred_did text not null references public.referral_financial_relationships(referred_did),
  prepared_at timestamptz not null default clock_timestamp(),
  observed_head bigint check (observed_head >= 0),
  genesis text,
  eligible_after_slot bigint,
  eligible_at timestamptz,
  closed_at timestamptz,
  unique (cluster, proof_id),
  foreign key (wallet, referred_did) references public.referral_financial_wallets(wallet, did),
  check ((eligible_at is null and eligible_after_slot is null)
    or (eligible_at >= prepared_at and eligible_after_slot > observed_head and observed_head is not null and genesis is not null)),
  check (closed_at is null or closed_at >= prepared_at)
);
create table public.referral_attribution_audit (
  id uuid primary key default gen_random_uuid(),
  did text not null references public.referral_financial_identities(did),
  action text not null,
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);
create table public.referral_financial_review_flags (
  id uuid primary key default gen_random_uuid(),
  did text not null references public.referral_financial_identities(did),
  reason text not null check (char_length(reason) between 1 and 1000),
  created_at timestamptz not null default clock_timestamp()
);

create function public.referral_attribution_immutable()
returns trigger language plpgsql set search_path = pg_catalog as $fn$
begin
  raise exception 'financial attribution evidence is immutable' using errcode = '42501';
end;
$fn$;
-- Append-only objects remain immutable even if a role later receives broader grants.
do $guards$
declare object_name text;
begin
  foreach object_name in array array['referral_financial_identities', 'referral_financial_wallets',
    'referral_financial_invites', 'referral_financial_captures', 'referral_financial_relationships',
    'referral_attribution_audit', 'referral_financial_review_flags'] loop
    execute format('create trigger referral_immutable_rows before update or delete on public.%I for each row execute function public.referral_attribution_immutable()', object_name);
    execute format('create trigger referral_no_truncate before truncate on public.%I for each statement execute function public.referral_attribution_immutable()', object_name);
  end loop;
end;
$guards$;

create function public.referral_attribution_lifecycle_guard()
returns trigger language plpgsql set search_path = pg_catalog as $fn$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then raise exception 'financial evidence cannot be removed' using errcode = '42501'; end if;
  if tg_table_name in ('referral_wallet_proofs','referral_wallet_eligibility') then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || old.wallet, 0));
  end if;
  if tg_table_name = 'referral_wallet_proofs' then
    if (to_jsonb(new) - 'revoked_at') is distinct from (to_jsonb(old) - 'revoked_at')
      or old.revoked_at is not null or new.revoked_at is null then raise exception 'immutable ownership proof'; end if;
  elsif tg_table_name = 'referral_wallet_challenges' then
    if (to_jsonb(new) - 'consumed_at') is distinct from (to_jsonb(old) - 'consumed_at')
      or old.consumed_at is not null or new.consumed_at is null then raise exception 'immutable or consumed challenge'; end if;
  else
    if (to_jsonb(new) - array['observed_head','genesis','eligible_after_slot','eligible_at','closed_at'])
      is distinct from (to_jsonb(old) - array['observed_head','genesis','eligible_after_slot','eligible_at','closed_at'])
      or old.closed_at is not null
      or (old.observed_head is not null and (new.observed_head is distinct from old.observed_head or new.genesis is distinct from old.genesis))
      or (old.eligible_at is not null and (new.eligible_at is distinct from old.eligible_at or new.eligible_after_slot is distinct from old.eligible_after_slot))
    then raise exception 'immutable eligibility evidence'; end if;
  end if;
  return new;
end;
$fn$;
do $lifecycle$
declare object_name text;
begin
  foreach object_name in array array['referral_wallet_proofs','referral_wallet_challenges','referral_wallet_eligibility'] loop
    execute format('create trigger referral_lifecycle_guard before update or delete on public.%I for each row execute function public.referral_attribution_lifecycle_guard()', object_name);
    execute format('create trigger referral_lifecycle_no_truncate before truncate on public.%I for each statement execute function public.referral_attribution_lifecycle_guard()', object_name);
  end loop;
end;
$lifecycle$;

-- Only the dedicated, trusted backend attestor can call this function. SQL cannot verify Privy
-- sessions or Ed25519 proofs; the attestor MUST verify them before calling ownership actions.
-- All subsequent relationship, uniqueness, replay, and commission rules are enforced here.
create function public.referral_attribution_command(action_in text, input_in jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $fn$
declare
  did_in text := input_in->>'did';
  wallet_in text := input_in->>'wallet';
  capture_row public.referral_financial_captures;
  invite_row public.referral_financial_invites;
  relation_row public.referral_financial_relationships;
  challenge_row public.referral_wallet_challenges;
  eligibility_row public.referral_wallet_eligibility;
  proof_row public.referral_wallet_proofs;
  expected_genesis text;
begin
  if jsonb_typeof(input_in) is distinct from 'object' then raise exception 'financial object input required'; end if;
  if action_in = 'capture' then
    select * into invite_row from public.referral_financial_invites where code = input_in->>'code';
    if not found then raise exception 'unknown financial invite' using errcode = 'P0002'; end if;
    select * into capture_row from public.referral_financial_captures
      where token_hash = input_in->>'existing_hash' and expires_at > clock_timestamp();
    if found then return jsonb_build_object('reused',true,'expires_at',capture_row.expires_at); end if;
    insert into public.referral_financial_captures(token_hash,code) values (input_in->>'token_hash',invite_row.code)
      returning * into capture_row;
    return jsonb_build_object('reused',false,'expires_at',capture_row.expires_at);
  end if;

  if did_in is null or did_in not like 'did:privy:%' then raise exception 'verified Privy DID required'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-identity:' || did_in, 0));
  -- Deterministic order: identity -> wallet -> lifecycle rows. Commission INSERTs
  -- take only the wallet lock; they never request identity or lifecycle row locks.
  if action_in in ('enroll','revoke_wallet','prepare_eligibility') then
    if wallet_in is null then raise exception 'financial wallet required'; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || wallet_in, 0));
  elsif action_in in ('observe_head','open_eligibility') then
    select e.wallet into wallet_in from public.referral_wallet_eligibility e
      where e.id = (input_in->>'id')::uuid and e.referred_did = did_in;
    if wallet_in is null then raise exception 'eligibility is missing or closed'; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || wallet_in, 0));
  end if;

  if action_in = 'enroll' then
    insert into public.referral_financial_identities(did,environment) values (did_in,input_in->>'environment') on conflict do nothing;
    if not exists (select 1 from public.referral_financial_identities where did = did_in and environment = input_in->>'environment')
      then raise exception 'financial environment mismatch'; end if;
    -- Ownership of this address was read from Privy's server API, never from a request body.
    insert into public.referral_financial_wallets(wallet,did) values (wallet_in,did_in) on conflict do nothing;
    if not exists (select 1 from public.referral_financial_wallets where wallet = wallet_in and did = did_in)
      then raise exception 'wallet belongs to a different financial identity'; end if;
    if not exists (select 1 from public.referral_wallet_proofs where wallet = wallet_in) then
      insert into public.referral_wallet_proofs(wallet,proof_type,evidence)
        values (wallet_in,'privy_embedded',jsonb_build_object('did',did_in,'environment',input_in->>'environment'));
    elsif not exists (select 1 from public.referral_wallet_proofs where wallet = wallet_in and revoked_at is null) then
      -- A new login must not silently undo explicit revocation. Fresh signed evidence is required.
      raise exception 'wallet revoked; fresh ownership challenge required';
    end if;
    insert into public.referral_financial_invites(code,did,payout_wallet)
      values (input_in->>'code',did_in,wallet_in) on conflict (did) do nothing;

    if input_in->>'capture_hash' is not null then
      select * into capture_row from public.referral_financial_captures where token_hash = input_in->>'capture_hash';
      if not found or capture_row.expires_at <= clock_timestamp() then raise exception 'invalid or expired financial capture'; end if;
      select * into invite_row from public.referral_financial_invites where code = capture_row.code;
      if invite_row.did = did_in then raise exception 'same-identity self-referral'; end if;
      if exists (select 1 from public.referral_financial_wallets where wallet = invite_row.payout_wallet and did = did_in)
        then raise exception 'same-wallet self-referral'; end if;
      if not exists (select 1 from public.referral_wallet_proofs where wallet = invite_row.payout_wallet and revoked_at is null)
        then raise exception 'referrer payout wallet has no active ownership proof'; end if;
      insert into public.referral_financial_relationships(referred_did,referrer_did,referrer_wallet,capture_hash)
        values (did_in,invite_row.did,invite_row.payout_wallet,capture_row.token_hash) on conflict do nothing;
      select * into relation_row from public.referral_financial_relationships where referred_did = did_in;
      if relation_row.referrer_did <> invite_row.did then raise exception 'financial referrer is immutable'; end if;
    end if;
    select * into invite_row from public.referral_financial_invites where did = did_in;
    insert into public.referral_attribution_audit(did,action,evidence) values (did_in,'enrollment_verified',jsonb_build_object('wallet',wallet_in));
    return jsonb_build_object('did',did_in,'wallet',wallet_in,'code',invite_row.code,
      'hasReferrer',exists(select 1 from public.referral_financial_relationships where referred_did = did_in));
  end if;

  if not exists (select 1 from public.referral_financial_identities where did = did_in) then raise exception 'enroll identity first'; end if;
  if action_in = 'challenge' then
    if not exists (select 1 from public.referral_financial_identities where did = did_in and environment = input_in->>'environment')
      then raise exception 'financial environment mismatch'; end if;
    if exists (select 1 from public.referral_financial_wallets where wallet = wallet_in and did <> did_in)
      then raise exception 'wallet belongs to another identity'; end if;
    if (select count(*) from public.referral_wallet_challenges where did = did_in and created_at > clock_timestamp() - interval '5 minutes') >= 10
      then raise exception 'too many financial wallet challenges'; end if;
    insert into public.referral_wallet_challenges(id,did,wallet,nonce,domain,environment)
      values ((input_in->>'id')::uuid,did_in,wallet_in,input_in->>'nonce',input_in->>'domain',input_in->>'environment')
      returning * into challenge_row;
    return to_jsonb(challenge_row);
  elsif action_in in ('read_challenge','prove_wallet') then
    select * into challenge_row from public.referral_wallet_challenges where id = (input_in->>'id')::uuid and did = did_in for update;
    if not found then raise exception 'unknown ownership challenge'; end if;
    if action_in = 'read_challenge' then return to_jsonb(challenge_row); end if;
    if challenge_row.consumed_at is not null or challenge_row.expires_at <= clock_timestamp()
      then raise exception 'expired or consumed ownership challenge'; end if;
    if coalesce(input_in->>'signature','') !~ '^[1-9A-HJ-NP-Za-km-z]{64,100}$' then raise exception 'signature evidence required'; end if;
    insert into public.referral_financial_wallets(wallet,did) values (challenge_row.wallet,did_in) on conflict do nothing;
    if not exists(select 1 from public.referral_financial_wallets where wallet = challenge_row.wallet and did = did_in)
      then raise exception 'wallet belongs to another identity'; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || challenge_row.wallet, 0));
    update public.referral_wallet_challenges set consumed_at = clock_timestamp() where id = challenge_row.id;
    select * into proof_row from public.referral_wallet_proofs where wallet = challenge_row.wallet and revoked_at is null;
    if not found then
      insert into public.referral_wallet_proofs(wallet,proof_type,evidence) values (challenge_row.wallet,'ed25519_challenge',
        jsonb_build_object('challenge',to_jsonb(challenge_row),'signature',input_in->>'signature')) returning * into proof_row;
    end if;
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'wallet_signature_verified',
      jsonb_build_object('wallet',challenge_row.wallet,'challenge_id',challenge_row.id,'signature',input_in->>'signature'));
    return jsonb_build_object('wallet',challenge_row.wallet,'proofId',proof_row.id);
  elsif action_in = 'revoke_wallet' then
    if not exists(select 1 from public.referral_financial_wallets where wallet = wallet_in and did = did_in) then raise exception 'wallet not owned'; end if;
    update public.referral_wallet_proofs set revoked_at = clock_timestamp() where wallet = wallet_in and revoked_at is null;
    update public.referral_wallet_eligibility set closed_at = clock_timestamp() where wallet = wallet_in and closed_at is null;
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'wallet_revoked',jsonb_build_object('wallet',wallet_in));
    return jsonb_build_object('revoked',true);
  elsif action_in = 'flag_review' then
    insert into public.referral_financial_review_flags(did,reason) values(did_in,input_in->>'reason');
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'payout_review_flagged',jsonb_build_object('reason',input_in->>'reason'));
    return jsonb_build_object('flagged',true);
  elsif action_in = 'prepare_eligibility' then
    if not exists(select 1 from public.referral_financial_wallets where wallet = wallet_in and did = did_in) then raise exception 'wallet not owned'; end if;
    select * into proof_row from public.referral_wallet_proofs where wallet = wallet_in and revoked_at is null;
    if not found then raise exception 'wallet ownership is not active'; end if;
    if not exists(select 1 from public.referral_financial_relationships where referred_did = did_in)
      then return jsonb_build_object('state','no_referrer'); end if;
    select c.expected_genesis into expected_genesis from public.referral_attribution_clusters c where c.cluster = input_in->>'cluster';
    if expected_genesis is null then raise exception 'unconfigured or mismatched cluster genesis'; end if;
    insert into public.referral_wallet_eligibility(cluster,wallet,proof_id,referred_did)
      values(input_in->>'cluster',wallet_in,proof_row.id,did_in) on conflict do nothing;
    select * into eligibility_row from public.referral_wallet_eligibility where cluster = input_in->>'cluster' and proof_id = proof_row.id;
    if eligibility_row.closed_at is not null or (eligibility_row.genesis is not null and eligibility_row.genesis is distinct from expected_genesis)
      then raise exception 'closed or stale financial eligibility'; end if;
    return jsonb_build_object('id',eligibility_row.id,'state',case when eligibility_row.eligible_at is null then 'pending' else 'ready' end,
      'observed_head',eligibility_row.observed_head::text,'genesis',eligibility_row.genesis);
  elsif action_in in ('observe_head','open_eligibility') then
    select * into eligibility_row from public.referral_wallet_eligibility where id = (input_in->>'id')::uuid and referred_did = did_in for update;
    if not found or eligibility_row.closed_at is not null then raise exception 'eligibility is missing or closed'; end if;
    select * into proof_row from public.referral_wallet_proofs where id = eligibility_row.proof_id and revoked_at is null;
    if not found then raise exception 'ownership proof revoked'; end if;
    select c.expected_genesis into expected_genesis from public.referral_attribution_clusters c where c.cluster = eligibility_row.cluster;
    if expected_genesis is null or expected_genesis is distinct from input_in->>'genesis' then raise exception 'unconfigured or mismatched cluster genesis'; end if;
    if eligibility_row.genesis is not null and eligibility_row.genesis is distinct from expected_genesis
      then raise exception 'closed or stale financial eligibility'; end if;
    if eligibility_row.eligible_at is not null then return jsonb_build_object('id',eligibility_row.id,'state','ready'); end if;
    if action_in = 'observe_head' then
      if eligibility_row.observed_head is null then
        update public.referral_wallet_eligibility set observed_head = (input_in->>'head')::bigint, genesis = expected_genesis where id = eligibility_row.id;
      end if;
      return jsonb_build_object('id',eligibility_row.id,'state','pending','retryable',true);
    end if;
    if eligibility_row.observed_head is null or (input_in->>'finalized_slot')::bigint <= eligibility_row.observed_head
      or input_in->>'finalized_slot' is null then raise exception 'a later finalized boundary is required'; end if;
    update public.referral_wallet_eligibility set eligible_after_slot = (input_in->>'finalized_slot')::bigint,
      eligible_at = clock_timestamp() where id = eligibility_row.id;
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'eligibility_opened',input_in - 'did');
    return jsonb_build_object('id',eligibility_row.id,'state','ready');
  end if;
  raise exception 'unknown financial attribution action';
end;
$fn$;

-- The indexer resolves cluster-specific evidence; Phase B's global verified_slot is not used.
create function public.referral_resolve_financial_attribution(cluster_in text, wallet_in text)
returns table(referred_wallet text, referrer_wallet text, referred_did text, referrer_did text,
  verified_at timestamptz, verified_slot text, eligibility_id uuid, eligibility_genesis text)
language sql stable security definer set search_path = pg_catalog as $fn$
  select e.wallet,r.referrer_wallet,r.referred_did,r.referrer_did,e.eligible_at,e.eligible_after_slot::text,e.id,e.genesis
  from public.referral_wallet_eligibility e
  join public.referral_wallet_proofs p on p.id = e.proof_id and p.wallet = e.wallet
  join public.referral_financial_relationships r on r.referred_did = e.referred_did
  join public.referral_attribution_clusters g on g.cluster = e.cluster and g.expected_genesis = e.genesis
  where e.cluster = cluster_in and e.wallet = wallet_in and e.eligible_at is not null
    and e.closed_at is null and p.revoked_at is null;
$fn$;

alter table public.referral_commissions add column attribution_eligibility_id uuid references public.referral_wallet_eligibility(id);
create function public.referral_guard_commission_attribution()
returns trigger language plpgsql security definer set search_path = pg_catalog as $fn$
declare matched_id uuid;
begin
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - array['status','settlement_signature','settled_at','payout_id','updated_at'])
      is distinct from (to_jsonb(old) - array['status','settlement_signature','settled_at','payout_id','updated_at'])
      then raise exception 'commission source and attribution are immutable'; end if;
    return new;
  end if;
  -- Linearization point shared with revoke_wallet and lifecycle guards, held to COMMIT.
  -- READ COMMITTED gives the checks below a fresh snapshot AFTER any lock wait.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || new.referred_wallet, 0));
  -- Exact source replays retain their original proof, including after wallet revocation.
  select c.attribution_eligibility_id into matched_id from public.referral_commissions c
    where c.cluster = new.cluster and c.program_id = new.program_id and c.trade_signature = new.trade_signature
      and c.event_index = new.event_index and c.fee_source = new.fee_source
      and c.referred_wallet = new.referred_wallet and c.referrer_wallet = new.referrer_wallet
      and c.market_address = new.market_address and c.market_creator = new.market_creator
      and c.is_buy = new.is_buy and c.is_official = new.is_official
      and c.eligible_fee_lamports = new.eligible_fee_lamports and c.commission_bps = new.commission_bps
      and c.commission_lamports = new.commission_lamports and c.trade_slot = new.trade_slot
      and c.trade_finalized_at = new.trade_finalized_at;
  if found then new.attribution_eligibility_id := matched_id; return new; end if;
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'new financial accrual requires READ COMMITTED isolation' using errcode = '25000';
  end if;

  select e.id into matched_id from public.referral_wallet_eligibility e
    join public.referral_wallet_proofs p on p.id = e.proof_id and p.wallet = e.wallet
    join public.referral_financial_relationships r on r.referred_did = e.referred_did
    join public.referral_financial_settings s on s.cluster = e.cluster
    join public.referral_attribution_clusters g on g.cluster = e.cluster and g.expected_genesis = e.genesis
    where e.cluster = new.cluster and e.wallet = new.referred_wallet
      and r.referrer_wallet = new.referrer_wallet and r.referred_did <> r.referrer_did
      and new.referred_wallet <> new.referrer_wallet
      and e.closed_at is null and p.revoked_at is null and e.eligible_at is not null
      and new.trade_slot > e.eligible_after_slot and new.trade_finalized_at >= e.eligible_at
      and new.trade_finalized_at >= p.verified_at and new.trade_finalized_at >= r.assigned_at
      and s.commissions_enabled and s.program_id = new.program_id
      and s.activation_slot is not null and new.trade_slot > s.activation_slot
      and s.activation_at is not null and new.trade_finalized_at >= s.activation_at;
  if not found then raise exception 'commission lacks eligible verified financial attribution' using errcode = '42501'; end if;
  new.attribution_eligibility_id := matched_id;
  return new;
end;
$fn$;
create trigger referral_commission_attribution_guard before insert or update on public.referral_commissions
  for each row execute function public.referral_guard_commission_attribution();

-- Close direct service-role mutations. Phase A's restricted RPC now passes through the guard above.
revoke all on public.referral_commissions from public, anon, authenticated, service_role;
grant select on public.referral_commissions to service_role;

do $permissions$
declare object_name text;
begin
  foreach object_name in array array['referral_financial_identities','referral_financial_wallets','referral_wallet_proofs',
    'referral_financial_invites','referral_financial_captures','referral_financial_relationships','referral_wallet_challenges',
    'referral_attribution_clusters','referral_wallet_eligibility','referral_attribution_audit','referral_financial_review_flags'] loop
    execute format('alter table public.%I enable row level security',object_name);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role, referral_attribution_verifier',object_name);
  end loop;
end;
$permissions$;
revoke all on function public.referral_attribution_command(text,jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_attribution_command(text,jsonb) to referral_attribution_verifier;
revoke all on function public.referral_resolve_financial_attribution(text,text) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_resolve_financial_attribution(text,text) to service_role;
revoke all on function public.referral_attribution_immutable() from public,anon,authenticated,service_role,referral_attribution_verifier;
revoke all on function public.referral_attribution_lifecycle_guard() from public,anon,authenticated,service_role,referral_attribution_verifier;
revoke all on function public.referral_guard_commission_attribution() from public,anon,authenticated,service_role,referral_attribution_verifier;

-- No legacy ACLs are changed here. Fail closed if any deployed privileged RPC
-- remains reachable by the verifier, including through PUBLIC or parent roles.
do $verifier_boundary$
begin
  if exists (select 1 from pg_catalog.pg_roles r
    where r.rolname <> 'referral_attribution_verifier'
      and pg_catalog.pg_has_role('referral_attribution_verifier',r.oid,'MEMBER')) then
    raise exception 'financial verifier has unexpected parent memberships';
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where p.prosecdef and n.nspname not in ('pg_catalog','information_schema')
      and p.oid <> 'public.referral_attribution_command(text,jsonb)'::regprocedure
      and pg_catalog.has_function_privilege('referral_attribution_verifier',p.oid,'EXECUTE')) then
    raise exception 'financial verifier can execute an unrelated SECURITY DEFINER RPC';
  end if;
end;
$verifier_boundary$;



-- SOURCE: 20261031_referral_user_journey.sql
-- MANUAL INSTALL ONLY. New financial objects / financial RPC extension only.
-- Does not enable commissions, configure a domain, or change legacy functionality.

set local search_path = pg_catalog;
set local lock_timeout = '5s';
do $preflight$
begin
  if current_user <> 'postgres' then raise exception 'install as reviewed postgres owner'; end if;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    then raise exception 'commissions must remain disabled'; end if;
  if not exists(select 1 from pg_proc where oid=to_regprocedure('public.referral_attribution_command(text,jsonb)')
    and prosecdef and pg_get_userbyid(proowner)='postgres' and proconfig=array['search_path=pg_catalog']
    and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='c8545b3b999e67b8da5e546c6afb6be45807afea3da43ee3a50019fe85ac159a')
    then raise exception 'Phase C command baseline differs; stop for review'; end if;
  if not exists(select 1 from pg_constraint where conrelid='public.referral_wallet_challenges'::regclass
    and conname='referral_wallet_challenges_domain_check' and contype='c')
    then raise exception 'challenge constraint baseline differs'; end if;
end
$preflight$;

create table public.referral_financial_origins (
  environment text primary key check (environment ~ '^[a-z0-9-]{1,40}$'),
  origin text not null unique check (origin ~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?$'),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.referral_financial_origins enable row level security;
revoke all on public.referral_financial_origins from public,anon,authenticated,service_role,referral_attribution_verifier;
-- No rows inserted: operator must independently approve the HTTPS DEV origin.
alter table public.referral_wallet_challenges drop constraint referral_wallet_challenges_domain_check;
alter table public.referral_wallet_challenges add constraint referral_wallet_challenges_https_domain
  check(domain ~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?$');
create function public.referral_challenge_origin_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
begin
  if not exists(select 1 from public.referral_financial_origins o where o.environment=new.environment and o.origin=new.domain)
    then raise exception 'financial origin mismatch'; end if;
  return new;
end
$guard$;
revoke all on function public.referral_challenge_origin_guard() from public,anon,authenticated,service_role,referral_attribution_verifier;
create trigger referral_challenge_origin_guard before insert on public.referral_wallet_challenges
for each row execute function public.referral_challenge_origin_guard();

create or replace function public.referral_attribution_command(action_in text, input_in jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $fn$
declare
  did_in text := input_in->>'did';
  wallet_in text := input_in->>'wallet';
  capture_row public.referral_financial_captures;
  invite_row public.referral_financial_invites;
  relation_row public.referral_financial_relationships;
  challenge_row public.referral_wallet_challenges;
  eligibility_row public.referral_wallet_eligibility;
  proof_row public.referral_wallet_proofs;
  expected_genesis text;
  approved_origin text;
  changed boolean := false;
  affected integer;
begin
  if jsonb_typeof(input_in) is distinct from 'object' then raise exception 'financial object input required'; end if;
  if action_in = 'capture' then
    select o.origin into approved_origin from public.referral_financial_origins o where o.environment = input_in->>'environment';
    if approved_origin is null then raise exception 'financial origin is not configured'; end if;
    if approved_origin is distinct from input_in->>'origin' then raise exception 'financial origin mismatch'; end if;
    select i.* into invite_row from public.referral_financial_invites i join public.referral_financial_identities fi on fi.did=i.did
      where i.code = input_in->>'code' and fi.environment = input_in->>'environment';
    if not found then raise exception 'unknown financial invite' using errcode = 'P0002'; end if;
    select * into capture_row from public.referral_financial_captures
      where token_hash = input_in->>'existing_hash' and expires_at > clock_timestamp();
    if found then return jsonb_build_object('reused',true,'expires_at',capture_row.expires_at); end if;
    insert into public.referral_financial_captures(token_hash,code) values (input_in->>'token_hash',invite_row.code)
      returning * into capture_row;
    return jsonb_build_object('reused',false,'expires_at',capture_row.expires_at);
  end if;

  if did_in is null or did_in not like 'did:privy:%' then raise exception 'verified Privy DID required'; end if;

  -- Read-only action: identity is supplied ONLY by the trusted server verifier.
  -- No direct table rights, referrer/wallet selector, client DID or legacy source.
    select o.origin into approved_origin from public.referral_financial_origins o where o.environment = input_in->>'environment';
    if approved_origin is null then raise exception 'financial origin is not configured'; end if;
    if approved_origin is distinct from input_in->>'origin' then raise exception 'financial origin mismatch'; end if;

  if exists(select 1 from public.referral_financial_identities where did=did_in and environment <> input_in->>'environment')
    then raise exception 'financial environment mismatch'; end if;
  if action_in = 'summary' then
    if input_in->>'cluster' is distinct from 'mainnet-beta' then raise exception 'financial cluster is not approved'; end if;
    return jsonb_build_object(
      'did',did_in,'enrolled',exists(select 1 from public.referral_financial_identities where did=did_in),
      'code',(select code from public.referral_financial_invites where did=did_in),
      'link',null,'cluster',input_in->>'cluster',
      'commissionsEnabled',(select commissions_enabled from public.referral_financial_settings where cluster=input_in->>'cluster'),
      'referredCount',(select count(*)::text from public.referral_financial_relationships where referrer_did=did_in),
      'confirmedPayoutLamports',(select coalesce(sum(p.amount_lamports),0)::text from public.referral_payouts p
        join public.referral_payout_batches b on b.id=p.batch_id
        where b.cluster=input_in->>'cluster' and p.status='confirmed' and p.confirmed_at is not null
          and exists(select 1 from public.referral_financial_wallets w where w.did=did_in and w.wallet=p.referrer_wallet)),
      'wallets',(select coalesce(jsonb_agg(jsonb_build_object(
        'wallet',w.wallet,'verified',p.id is not null,
        'genesis',e.genesis,'eligibleAfterSlot',e.eligible_after_slot::text,
        'state',case when p.id is null then 'revoked'
          when not exists(select 1 from public.referral_financial_relationships r where r.referred_did=did_in) then 'no_referrer'
          when e.closed_at is not null then 'revoked'
          when e.eligible_at is not null and (g.expected_genesis is null or e.genesis is distinct from g.expected_genesis) then 'stale'
          when e.eligible_at is not null then 'ready' else 'pending' end
        ) order by w.wallet),'[]'::jsonb)
        from public.referral_financial_wallets w
        left join public.referral_wallet_proofs p on p.wallet=w.wallet and p.revoked_at is null
        left join public.referral_wallet_eligibility e on e.proof_id=p.id and e.cluster=input_in->>'cluster'
        left join public.referral_attribution_clusters g on g.cluster=input_in->>'cluster'
        where w.did=did_in)
    ) || (select jsonb_build_object(
      'pendingLamports',coalesce(sum(c.commission_lamports) filter(where c.status='pending'),0)::text,
      'availableLamports',coalesce(sum(c.commission_lamports) filter(where c.status='available'),0)::text,
      'reservedLamports',coalesce(sum(c.commission_lamports) filter(where c.status='reserved'),0)::text)
      from public.referral_commissions c
      where c.cluster=input_in->>'cluster'
        and exists(select 1 from public.referral_financial_wallets w where w.did=did_in and w.wallet=c.referrer_wallet));
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-identity:' || did_in, 0));
  -- Deterministic order: identity -> wallet -> lifecycle rows. Commission INSERTs
  -- take only the wallet lock; they never request identity or lifecycle row locks.
  if action_in in ('enroll','revoke_wallet','prepare_eligibility') then
    if wallet_in is null then raise exception 'financial wallet required'; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || wallet_in, 0));
  elsif action_in in ('observe_head','open_eligibility') then
    select e.wallet into wallet_in from public.referral_wallet_eligibility e
      where e.id = (input_in->>'id')::uuid and e.referred_did = did_in;
    if wallet_in is null then raise exception 'eligibility is missing or closed'; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || wallet_in, 0));
  end if;

  if action_in = 'enroll' then
    insert into public.referral_financial_identities(did,environment) values (did_in,input_in->>'environment') on conflict do nothing;
    get diagnostics affected = row_count; changed := changed or affected > 0;
    if not exists (select 1 from public.referral_financial_identities where did = did_in and environment = input_in->>'environment')
      then raise exception 'financial environment mismatch'; end if;
    -- Ownership of this address was read from Privy's server API, never from a request body.
    insert into public.referral_financial_wallets(wallet,did) values (wallet_in,did_in) on conflict do nothing;
    get diagnostics affected = row_count; changed := changed or affected > 0;
    if not exists (select 1 from public.referral_financial_wallets where wallet = wallet_in and did = did_in)
      then raise exception 'wallet belongs to a different financial identity'; end if;
    if not exists (select 1 from public.referral_wallet_proofs where wallet = wallet_in) then
      insert into public.referral_wallet_proofs(wallet,proof_type,evidence)
        values (wallet_in,'privy_embedded',jsonb_build_object('did',did_in,'environment',input_in->>'environment'));
    get diagnostics affected = row_count; changed := changed or affected > 0;
    elsif not exists (select 1 from public.referral_wallet_proofs where wallet = wallet_in and revoked_at is null) then
      -- A new login must not silently undo explicit revocation. Fresh signed evidence is required.
      raise exception 'wallet revoked; fresh ownership challenge required';
    end if;
    insert into public.referral_financial_invites(code,did,payout_wallet)
      values (input_in->>'code',did_in,wallet_in) on conflict (did) do nothing;
    get diagnostics affected = row_count; changed := changed or affected > 0;

    if input_in->>'capture_hash' is not null then
      select * into capture_row from public.referral_financial_captures where token_hash = input_in->>'capture_hash';
      if not found or capture_row.expires_at <= clock_timestamp() then raise exception 'invalid or expired financial capture'; end if;
      select * into invite_row from public.referral_financial_invites where code = capture_row.code;
      if invite_row.did = did_in then raise exception 'same-identity self-referral'; end if;
      if exists (select 1 from public.referral_financial_wallets where wallet = invite_row.payout_wallet and did = did_in)
        then raise exception 'same-wallet self-referral'; end if;
      if not exists (select 1 from public.referral_wallet_proofs where wallet = invite_row.payout_wallet and revoked_at is null)
        then raise exception 'referrer payout wallet has no active ownership proof'; end if;
      insert into public.referral_financial_relationships(referred_did,referrer_did,referrer_wallet,capture_hash)
        values (did_in,invite_row.did,invite_row.payout_wallet,capture_row.token_hash) on conflict do nothing;
    get diagnostics affected = row_count; changed := changed or affected > 0;
      select * into relation_row from public.referral_financial_relationships where referred_did = did_in;
      if relation_row.referrer_did <> invite_row.did then raise exception 'financial referrer is immutable'; end if;
    end if;
    select * into invite_row from public.referral_financial_invites where did = did_in;
    if changed then
      insert into public.referral_attribution_audit(did,action,evidence) values (did_in,'enrollment_verified',jsonb_build_object('wallet',wallet_in));
    end if;
    return jsonb_build_object('did',did_in,'wallet',wallet_in,'code',invite_row.code,
      'hasReferrer',exists(select 1 from public.referral_financial_relationships where referred_did = did_in));
  end if;

  if not exists (select 1 from public.referral_financial_identities where did = did_in) then raise exception 'enroll identity first'; end if;
  if action_in = 'challenge' then
    if not exists (select 1 from public.referral_financial_identities where did = did_in and environment = input_in->>'environment')
      then raise exception 'financial environment mismatch'; end if;
    if exists (select 1 from public.referral_financial_wallets where wallet = wallet_in and did <> did_in)
      then raise exception 'wallet belongs to another identity'; end if;
    if (select count(*) from public.referral_wallet_challenges where did = did_in and created_at > clock_timestamp() - interval '5 minutes') >= 10
      then raise exception 'too many financial wallet challenges'; end if;
    insert into public.referral_wallet_challenges(id,did,wallet,nonce,domain,environment)
      values ((input_in->>'id')::uuid,did_in,wallet_in,input_in->>'nonce',input_in->>'domain',input_in->>'environment')
      returning * into challenge_row;
    return to_jsonb(challenge_row);
  elsif action_in in ('read_challenge','prove_wallet') then
    select * into challenge_row from public.referral_wallet_challenges where id = (input_in->>'id')::uuid and did = did_in for update;
    if not found then raise exception 'unknown ownership challenge'; end if;
    if action_in = 'read_challenge' then return to_jsonb(challenge_row); end if;
    if challenge_row.consumed_at is not null or challenge_row.expires_at <= clock_timestamp()
      then raise exception 'expired or consumed ownership challenge'; end if;
    if coalesce(input_in->>'signature','') !~ '^[1-9A-HJ-NP-Za-km-z]{64,100}$' then raise exception 'signature evidence required'; end if;
    insert into public.referral_financial_wallets(wallet,did) values (challenge_row.wallet,did_in) on conflict do nothing;
    if not exists(select 1 from public.referral_financial_wallets where wallet = challenge_row.wallet and did = did_in)
      then raise exception 'wallet belongs to another identity'; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial-wallet:' || challenge_row.wallet, 0));
    update public.referral_wallet_challenges set consumed_at = clock_timestamp() where id = challenge_row.id;
    select * into proof_row from public.referral_wallet_proofs where wallet = challenge_row.wallet and revoked_at is null;
    if not found then
      insert into public.referral_wallet_proofs(wallet,proof_type,evidence) values (challenge_row.wallet,'ed25519_challenge',
        jsonb_build_object('challenge',to_jsonb(challenge_row),'signature',input_in->>'signature')) returning * into proof_row;
    end if;
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'wallet_signature_verified',
      jsonb_build_object('wallet',challenge_row.wallet,'challenge_id',challenge_row.id,'signature',input_in->>'signature'));
    return jsonb_build_object('wallet',challenge_row.wallet,'proofId',proof_row.id);
  elsif action_in = 'revoke_wallet' then
    if not exists(select 1 from public.referral_financial_wallets where wallet = wallet_in and did = did_in) then raise exception 'wallet not owned'; end if;
    update public.referral_wallet_proofs set revoked_at = clock_timestamp() where wallet = wallet_in and revoked_at is null;
    update public.referral_wallet_eligibility set closed_at = clock_timestamp() where wallet = wallet_in and closed_at is null;
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'wallet_revoked',jsonb_build_object('wallet',wallet_in));
    return jsonb_build_object('revoked',true);
  elsif action_in = 'flag_review' then
    insert into public.referral_financial_review_flags(did,reason) values(did_in,input_in->>'reason');
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'payout_review_flagged',jsonb_build_object('reason',input_in->>'reason'));
    return jsonb_build_object('flagged',true);
  elsif action_in = 'prepare_eligibility' then
    if not exists(select 1 from public.referral_financial_wallets where wallet = wallet_in and did = did_in) then raise exception 'wallet not owned'; end if;
    select * into proof_row from public.referral_wallet_proofs where wallet = wallet_in and revoked_at is null;
    if not found then raise exception 'wallet ownership is not active'; end if;
    if not exists(select 1 from public.referral_financial_relationships where referred_did = did_in)
      then return jsonb_build_object('state','no_referrer'); end if;
    select c.expected_genesis into expected_genesis from public.referral_attribution_clusters c where c.cluster = input_in->>'cluster';
    if expected_genesis is null then raise exception 'unconfigured or mismatched cluster genesis'; end if;
    insert into public.referral_wallet_eligibility(cluster,wallet,proof_id,referred_did)
      values(input_in->>'cluster',wallet_in,proof_row.id,did_in) on conflict do nothing;
    select * into eligibility_row from public.referral_wallet_eligibility where cluster = input_in->>'cluster' and proof_id = proof_row.id;
    if eligibility_row.closed_at is not null or (eligibility_row.genesis is not null and eligibility_row.genesis is distinct from expected_genesis)
      then raise exception 'closed or stale financial eligibility'; end if;
    return jsonb_build_object('id',eligibility_row.id,'state',case when eligibility_row.eligible_at is null then 'pending' else 'ready' end,
      'observed_head',eligibility_row.observed_head::text,'genesis',eligibility_row.genesis);
  elsif action_in in ('observe_head','open_eligibility') then
    select * into eligibility_row from public.referral_wallet_eligibility where id = (input_in->>'id')::uuid and referred_did = did_in for update;
    if not found or eligibility_row.closed_at is not null then raise exception 'eligibility is missing or closed'; end if;
    select * into proof_row from public.referral_wallet_proofs where id = eligibility_row.proof_id and revoked_at is null;
    if not found then raise exception 'ownership proof revoked'; end if;
    select c.expected_genesis into expected_genesis from public.referral_attribution_clusters c where c.cluster = eligibility_row.cluster;
    if expected_genesis is null or expected_genesis is distinct from input_in->>'genesis' then raise exception 'unconfigured or mismatched cluster genesis'; end if;
    if eligibility_row.genesis is not null and eligibility_row.genesis is distinct from expected_genesis
      then raise exception 'closed or stale financial eligibility'; end if;
    if eligibility_row.eligible_at is not null then return jsonb_build_object('id',eligibility_row.id,'state','ready'); end if;
    if action_in = 'observe_head' then
      if eligibility_row.observed_head is null then
        update public.referral_wallet_eligibility set observed_head = (input_in->>'head')::bigint, genesis = expected_genesis where id = eligibility_row.id;
      end if;
      return jsonb_build_object('id',eligibility_row.id,'state','pending','retryable',true);
    end if;
    if eligibility_row.observed_head is null or (input_in->>'finalized_slot')::bigint <= eligibility_row.observed_head
      or input_in->>'finalized_slot' is null then raise exception 'a later finalized boundary is required'; end if;
    update public.referral_wallet_eligibility set eligible_after_slot = (input_in->>'finalized_slot')::bigint,
      eligible_at = clock_timestamp() where id = eligibility_row.id;
    insert into public.referral_attribution_audit(did,action,evidence) values(did_in,'eligibility_opened',input_in - 'did');
    return jsonb_build_object('id',eligibility_row.id,'state','ready');
  end if;
  raise exception 'unknown financial attribution action';
end;
$fn$;
revoke all on function public.referral_attribution_command(text,jsonb) from public,anon,authenticated,service_role,referral_attribution_verifier;
grant execute on function public.referral_attribution_command(text,jsonb) to referral_attribution_verifier;


-- SOURCE: 20261103_referral_reporting_admin.sql
-- DEV-only reporting and payout PREPARATION. No activation or payment execution.
-- Review/install manually. Never re-run already-installed migrations.

do $preflight$
declare approved_project text:='lrzxrciozsujfpxbazmq';
begin
  if approved_project is distinct from 'lrzxrciozsujfpxbazmq' then raise exception 'explicit DEV project approval required'; end if;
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
  if input_in->>'cluster' is distinct from 'mainnet-beta' then raise exception 'admin financial DEVNET only' using errcode='42501'; end if;
  if action_in not in ('overview','prepare','approve','reject','set_minimum') then raise exception 'unsupported financial admin action'; end if;
  if wallet_value is not null and wallet_value !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then raise exception 'invalid wallet filter'; end if;
  if status_value is not null and status_value not in ('pending','available','reserved','paid','cancelled') then raise exception 'invalid status filter'; end if;
  limit_value:=least(50,greatest(1,coalesce((input_in->>'limit')::integer,50)));
  offset_value:=coalesce((input_in->>'offset')::integer,0);
  if offset_value<0 or offset_value>10000 then raise exception 'invalid financial pagination'; end if;
  if action_in<>'overview' then
    -- Mainnet weekly reservation remains available while verified accrual continues.
    -- Same cluster reservation lock as Phase A; stable lock order for every
    -- preparation/decision. No locks on unrelated application objects.
    perform pg_advisory_xact_lock(hashtextextended('referral-payout:mainnet-beta',0));
    if action_in='set_minimum' then
      if coalesce(input_in->>'minimumLamports','') !~ '^[1-9][0-9]{0,18}$' then raise exception 'positive integer lamports required'; end if;
      minimum_value:=(input_in->>'minimumLamports')::bigint;
      if minimum_value<10000000 then raise exception 'minimum must be at least 0.01 SOL'; end if;
      update public.referral_financial_settings set minimum_payout_lamports=minimum_value where cluster='mainnet-beta';
      insert into public.referral_financial_admin_audit(actor,action,metadata)
        values(actor_in,'minimum_updated',jsonb_build_object('cluster','mainnet-beta','minimumLamports',minimum_value::text));
    elsif action_in='prepare' then
      cutoff:=(input_in->>'cutoff')::timestamptz;
      if cutoff is null or not isfinite(cutoff) or cutoff>clock_timestamp() or cutoff<clock_timestamp()-interval '8 days'
        then raise exception 'recent non-future cutoff required'; end if;
      -- Preparing is a snapshot for the next Monday UTC, not executing a
      -- payment. Preserve Phase A's exact seven-day/Monday window constraint.
      cutoff:=(date_trunc('week',cutoff at time zone 'UTC') at time zone 'UTC');
      if exists(select 1 from public.referral_commissions where cluster='mainnet-beta' and status='available'
        and trade_finalized_at<cutoff and trade_finalized_at>clock_timestamp()) then raise exception 'future ledger evidence cannot be reserved'; end if;
      perform 1 from public.referral_commissions where cluster='mainnet-beta' and status='available'
        and trade_finalized_at<cutoff order by id for update;
      -- Phase A carries forward older available balances. Refuse the entire
      -- preparation rather than silently including any flagged beneficiary.
      if exists(select 1 from public.referral_commissions c where c.cluster='mainnet-beta' and c.status='available'
        and c.trade_finalized_at<cutoff and public.referral_financial_block_reason(c.id) is not null)
        then raise exception 'blocked commissions require review before preparation'; end if;
      select minimum_payout_lamports into strict minimum_value from public.referral_financial_settings where cluster='mainnet-beta';
      if not exists(select 1 from public.referral_commissions where cluster='mainnet-beta' and status='available' and trade_finalized_at<cutoff
        group by referrer_wallet having sum(commission_lamports::numeric)>=minimum_value) then raise exception 'no eligible beneficiary above minimum'; end if;
      batch_value:=public.referral_prepare_weekly_payout_batch('mainnet-beta',
        cutoff-interval '7 days',cutoff,(cutoff at time zone 'UTC')::date,actor_in);
    else
      batch_value:=(input_in->>'batchId')::uuid;
      select * into batch_row from public.referral_payout_batches where id=batch_value and cluster='mainnet-beta' for update;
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
      values(actor_in,action_in,jsonb_build_object('cluster','mainnet-beta','batchId',batch_value,'paymentExecuted',false));
    return jsonb_build_object('ok',true,'batchId',batch_value,'paymentExecuted',false);
  end if;

  select jsonb_build_object('cluster','mainnet-beta','paymentExecutionEnabled',false,
    'commissionsEnabled',(select commissions_enabled from public.referral_financial_settings where cluster='mainnet-beta'),
    'minimumLamports',(select minimum_payout_lamports::text from public.referral_financial_settings where cluster='mainnet-beta'),
    'activeTraderDefinition','Distinct referred identities with a non-cancelled recorded commission, lifetime DEVNET.',
    'totals',(select jsonb_build_object(
      'generatedLamports',coalesce(sum(commission_lamports) filter(where status<>'cancelled'),0)::text,
      'pendingLamports',coalesce(sum(commission_lamports) filter(where status='pending'),0)::text,
      'availableLamports',coalesce(sum(commission_lamports) filter(where status='available'),0)::text,
      'reservedLamports',coalesce(sum(commission_lamports) filter(where status='reserved'),0)::text,
      'paidLamports',coalesce(sum(commission_lamports) filter(where status='paid'),0)::text,
      'blockedLamports',coalesce(sum(commission_lamports) filter(where status in ('available','reserved') and public.referral_financial_block_reason(id) is not null),0)::text,
      'cancelledLamports',coalesce(sum(commission_lamports) filter(where status='cancelled'),0)::text)
      from public.referral_commissions where cluster='mainnet-beta'),
    'referrerCount',(select count(distinct referrer_did)::text from public.referral_financial_relationships),
    'referredCount',(select count(*)::text from public.referral_financial_relationships),
    'activeTraders',(select count(distinct e.referred_did)::text from public.referral_commissions c
      join public.referral_wallet_eligibility e on e.id=c.attribution_eligibility_id where c.cluster='mainnet-beta' and c.status<>'cancelled'),
    'referrers',(select coalesce(jsonb_agg(item order by did),'[]'::jsonb) from (
      select i.did,jsonb_build_object('did',i.did,'wallet',i.payout_wallet,
        'referredCount',(select count(*)::text from public.referral_financial_relationships r where r.referrer_did=i.did),
        'activeTraders',(select count(distinct e.referred_did)::text from public.referral_commissions c
          join public.referral_wallet_eligibility e on e.id=c.attribution_eligibility_id
          where c.cluster='mainnet-beta' and c.status<>'cancelled' and c.referrer_wallet=i.payout_wallet),
        'generatedLamports',coalesce(sum(c.commission_lamports) filter(where c.status<>'cancelled'),0)::text,
        'pendingLamports',coalesce(sum(c.commission_lamports) filter(where c.status='pending'),0)::text,
        'availableLamports',coalesce(sum(c.commission_lamports) filter(where c.status='available'),0)::text,
        'reservedLamports',coalesce(sum(c.commission_lamports) filter(where c.status='reserved'),0)::text,
        'paidLamports',coalesce(sum(c.commission_lamports) filter(where c.status='paid'),0)::text,
        'status',case when exists(select 1 from public.referral_financial_review_flags f where f.did=i.did)
          then 'review_required' else 'recorded' end) item
      from public.referral_financial_invites i left join public.referral_commissions c on c.referrer_wallet=i.payout_wallet and c.cluster='mainnet-beta'
      where exists(select 1 from public.referral_financial_relationships r where r.referrer_did=i.did)
        and (wallet_value is null or i.payout_wallet=wallet_value)
      group by i.did,i.payout_wallet order by i.did limit limit_value offset offset_value) refs),
    'commissions',(select coalesce(jsonb_agg(item order by stamp desc,id desc),'[]'::jsonb) from (
      select c.id,c.trade_finalized_at stamp,jsonb_build_object('id',c.id,'signature',c.trade_signature,'cluster',c.cluster,
        'traderWallet',c.referred_wallet,'referrerWallet',c.referrer_wallet,'feeSource',c.fee_source,
        'eligibleFeeLamports',c.eligible_fee_lamports::text,'commissionLamports',c.commission_lamports::text,
        'status',c.status,'date',c.trade_finalized_at,'blockReason',public.referral_financial_block_reason(c.id)) item
      from public.referral_commissions c where c.cluster='mainnet-beta' and (wallet_value is null or c.referrer_wallet=wallet_value)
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
      from public.referral_payout_batches b where b.cluster='mainnet-beta' order by b.created_at desc,b.id desc limit 20) batches),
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
insert into public.referral_payout_execution_settings(cluster) values('mainnet-beta');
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

insert into public.referral_financial_origins(environment,origin) values('production','https://funmarket.app');
update public.referral_attribution_clusters set expected_genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' where cluster='mainnet-beta';
commit;
