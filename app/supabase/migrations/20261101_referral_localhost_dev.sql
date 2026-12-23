-- MANUAL DEV ONLY, after 20261031_referral_user_journey.sql.
-- Operator must confirm the SQL Editor project is funmarket-dev-clone before
-- replacing NULL below with 'gvdgsulnogkmtdbwftcs'. This is an operator assertion,
-- NOT automatic discovery of the physical Supabase project.
begin;
set local search_path=pg_catalog;
set local lock_timeout='5s';
do $preflight$
declare approved_project text := null;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user <> 'postgres'
    then raise exception 'explicit DEV project approval required'; end if;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    then raise exception 'commissions must remain disabled'; end if;
  if not exists(select 1 from pg_constraint where conrelid='public.referral_financial_origins'::regclass
    and conname='referral_financial_origins_origin_check' and contype='c')
    or not exists(select 1 from pg_constraint where conrelid='public.referral_wallet_challenges'::regclass
    and conname='referral_wallet_challenges_https_domain' and contype='c')
    then raise exception 'journey migration baseline missing'; end if;
end
$preflight$;

-- No arbitrary HTTP, IP addresses, other ports, subdomains or URL paths.
alter table public.referral_financial_origins drop constraint referral_financial_origins_origin_check;
alter table public.referral_financial_origins add constraint referral_financial_origins_origin_check
  check(origin='http://localhost:3000' or origin ~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?$');
alter table public.referral_wallet_challenges drop constraint referral_wallet_challenges_https_domain;
alter table public.referral_wallet_challenges add constraint referral_wallet_challenges_https_domain
  check(domain='http://localhost:3000' or domain ~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?$');

-- Prevent accidental activation while a localhost environment is registered.
-- Existing immutable proofs and all legacy objects remain unchanged.
create function public.referral_localhost_activation_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
begin
  if new.commissions_enabled and exists(select 1 from public.referral_financial_origins
    where origin='http://localhost:3000') then
    raise exception 'remove localhost financial origin before any activation';
  end if;
  return new;
end
$guard$;
revoke all on function public.referral_localhost_activation_guard()
  from public,anon,authenticated,service_role,referral_attribution_verifier;
create trigger referral_localhost_activation_guard before insert or update on public.referral_financial_settings
for each row execute function public.referral_localhost_activation_guard();

create function public.referral_localhost_origin_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
begin
  if new.origin='http://localhost:3000' then
    lock table public.referral_financial_settings in share row exclusive mode;
  end if;
  if new.origin='http://localhost:3000' and (
    exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or not exists(select 1 from public.referral_attribution_clusters
      where cluster='devnet' and expected_genesis is not null and length(expected_genesis)>0)
  ) then raise exception 'localhost requires disabled commissions and configured devnet genesis'; end if;
  return new;
end
$guard$;
revoke all on function public.referral_localhost_origin_guard()
  from public,anon,authenticated,service_role,referral_attribution_verifier;
create trigger referral_localhost_origin_guard before insert or update on public.referral_financial_origins
for each row execute function public.referral_localhost_origin_guard();
commit;
