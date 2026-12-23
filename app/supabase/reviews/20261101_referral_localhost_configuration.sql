-- MANUAL ONLY: check project ref in the dashboard, then authorize explicitly.
-- Do not overwrite another origin or change an existing identity's environment.
begin;
set local search_path=pg_catalog;
do $configure$
declare
  approved_project text := null; -- Set to 'gvdgsulnogkmtdbwftcs' ONLY after checking DEV.
  approved_environment text := null; -- Match REFERRAL_ATTRIBUTION_ENVIRONMENT exactly.
  independently_verified_genesis text := null; -- Same independent devnet pin as server config.
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user <> 'postgres'
    or approved_environment is null or independently_verified_genesis is null
    then raise exception 'explicit DEV environment and independent genesis approval required'; end if;
  -- Serialize origin registration with the activation guard. These scripts are
  -- operator-only; no permissions are granted to the financial LOGIN.
  lock table public.referral_financial_settings in share row exclusive mode;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or not exists(select 1 from public.referral_attribution_clusters where cluster='devnet'
      and expected_genesis=independently_verified_genesis)
    then raise exception 'disabled commissions and matching SQL genesis required'; end if;
  if exists(select 1 from public.referral_financial_origins where environment=approved_environment
    and origin <> 'http://localhost:3000') then raise exception 'origin already configured differently; separate review required'; end if;
  insert into public.referral_financial_origins(environment,origin)
    values(approved_environment,'http://localhost:3000') on conflict(environment) do nothing;
end
$configure$;
-- READ ONLY verification inside the transaction; no financial/business data.
select cluster,commissions_enabled from public.referral_financial_settings order by cluster;
commit;
