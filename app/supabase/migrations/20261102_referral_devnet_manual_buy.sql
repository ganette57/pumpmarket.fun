-- DEV ONLY. Manual installation after separate approval. Installs CLOSED.
-- Keeps the existing attribution/activation/eligibility guards and RPCs.
begin;
set local search_path=pg_catalog;
set local lock_timeout='5s';
do $preflight$
declare approved_project text := null; -- Operator confirms gvdgsulnogkmtdbwftcs.
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user <> 'postgres'
    then raise exception 'explicit DEV project approval required'; end if;
  lock table public.referral_financial_settings in share row exclusive mode;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    then raise exception 'all commissions must be disabled before installation'; end if;
  if not exists(select 1 from pg_proc where oid=to_regprocedure('public.referral_localhost_activation_guard()')
    and prosecdef and pg_get_userbyid(proowner)='postgres' and proconfig=array['search_path=pg_catalog']
    and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='14541932677e3bd6947e2723be8d188fbd6016696047ddd4f798489e50366847')
    then raise exception 'localhost activation guard baseline differs'; end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.referral_financial_settings'::regclass
    and tgname='referral_localhost_activation_guard' and tgenabled='O'
    and tgfoid='public.referral_localhost_activation_guard()'::regprocedure)
    or not exists(select 1 from pg_trigger where tgrelid='public.referral_commissions'::regclass
      and tgname='referral_commission_attribution_guard' and tgenabled='O'
      and tgfoid='public.referral_guard_commission_attribution()'::regprocedure)
    or has_table_privilege('service_role','public.referral_commissions','INSERT,UPDATE,DELETE,TRUNCATE')
    then raise exception 'Phase C financial security boundary differs'; end if;
end
$preflight$;

create table public.referral_devnet_manual_gate (
  singleton boolean primary key default true check(singleton),
  genesis text not null check(btrim(genesis)<>''),
  starts_at timestamptz not null,
  start_slot bigint not null check(start_slot>=0),
  expires_at timestamptz not null check(expires_at>starts_at and expires_at<=starts_at+interval '30 minutes'),
  buyer_wallet text not null,
  referrer_wallet text not null check(buyer_wallet<>referrer_wallet),
  signature text check(signature ~ '^[1-9A-HJ-NP-Za-km-z]{64,88}$')
);
alter table public.referral_devnet_manual_gate enable row level security;
revoke all on public.referral_devnet_manual_gate from public,anon,authenticated,service_role,referral_attribution_verifier;

create or replace function public.referral_localhost_activation_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
declare gate public.referral_devnet_manual_gate;
begin
  if not new.commissions_enabled then return new; end if;
  if new.cluster <> 'devnet' then raise exception 'manual DEV installation forbids mainnet activation'; end if;
  select * into gate from public.referral_devnet_manual_gate where singleton for share;
  if not found or clock_timestamp()>=gate.expires_at
    or new.activation_at is distinct from gate.starts_at or new.activation_slot is distinct from gate.start_slot
    or new.commission_bps<>3000 or new.program_id<>'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ'
    or not exists(select 1 from public.referral_attribution_clusters where cluster='devnet' and expected_genesis=gate.genesis)
    then raise exception 'valid owner-approved DEVNET manual gate required'; end if;
  return new;
end
$guard$;
revoke all on function public.referral_localhost_activation_guard()
  from public,anon,authenticated,service_role,referral_attribution_verifier;

create function public.referral_devnet_manual_commission_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
declare gate public.referral_devnet_manual_gate;
begin
  select * into gate from public.referral_devnet_manual_gate where singleton for share;
  if not found or new.cluster<>'devnet' or clock_timestamp()>=gate.expires_at
    or gate.signature is null or new.trade_signature is distinct from gate.signature
    or new.referred_wallet is distinct from gate.buyer_wallet or new.referrer_wallet is distinct from gate.referrer_wallet
    or not new.is_buy or new.commission_bps<>3000 or new.program_id<>'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ'
    or new.trade_slot<=gate.start_slot or new.trade_finalized_at<gate.starts_at or new.trade_finalized_at>=gate.expires_at
    or not exists(select 1 from public.referral_attribution_clusters where cluster='devnet' and expected_genesis=gate.genesis)
    then raise exception 'commission outside approved DEVNET signature window' using errcode='42501'; end if;
  return new;
end
$guard$;
revoke all on function public.referral_devnet_manual_commission_guard()
  from public,anon,authenticated,service_role,referral_attribution_verifier;
create trigger referral_devnet_manual_commission_guard before insert on public.referral_commissions
for each row execute function public.referral_devnet_manual_commission_guard();
-- No gate row, settings update, payout, scheduler, webhook or activation.
commit;
