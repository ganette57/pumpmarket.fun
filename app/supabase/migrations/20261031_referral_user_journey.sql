-- MANUAL INSTALL ONLY. New financial objects / financial RPC extension only.
-- Does not enable commissions, configure a domain, or change legacy functionality.
begin;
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
    if input_in->>'cluster' is distinct from 'devnet' then raise exception 'financial cluster is not approved'; end if;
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
commit;
