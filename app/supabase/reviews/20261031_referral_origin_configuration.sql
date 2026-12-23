-- MANUAL DEV ONLY: funmarket-dev-clone / gvdgsulnogkmtdbwftcs.
-- Run ONLY after approval, migration installation and independent HTTPS origin verification.
begin;
set local search_path=pg_catalog;
do $configure$
declare
  operator_confirmed_dev boolean := false;
  approved_environment text := null; -- Exact existing REFERRAL_ATTRIBUTION_ENVIRONMENT.
  approved_origin text := null; -- Exact canonical REFERRAL_ATTRIBUTION_ORIGIN; no inferred domain.
begin
  if not operator_confirmed_dev then raise exception 'origin configuration not authorized'; end if;
  if current_user <> 'postgres' or approved_environment is null or approved_origin is null
    then raise exception 'operator/environment/origin confirmation required'; end if;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    then raise exception 'commissions must stay disabled'; end if;
  if exists(select 1 from public.referral_financial_origins where environment=approved_environment and origin <> approved_origin)
    then raise exception 'existing origin differs; stop for separate review'; end if;
  insert into public.referral_financial_origins(environment,origin)
    values(approved_environment,approved_origin) on conflict(environment) do nothing;
end
$configure$;
commit;
