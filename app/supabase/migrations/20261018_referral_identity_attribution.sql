-- Phase C.2.1. No legacy authentication, referral, rewards, or trading objects are modified.
-- Requires Phase A, its append-only audit patch, and Phase B. Activation is not changed.
begin;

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
grant referral_attribution_verifier to authenticator;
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
insert into public.referral_attribution_clusters(cluster) values ('devnet'), ('mainnet-beta');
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

commit;
