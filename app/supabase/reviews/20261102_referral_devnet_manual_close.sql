-- Recovery/normal close. DEV operator only. Does not erase ledger or evidence.
begin;
set local search_path=pg_catalog;
do $close$
declare approved_project text := null;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user<>'postgres'
    then raise exception 'explicit DEV project approval required'; end if;
  -- Same settings -> gate lock order as OPEN. Commission insert holds no
  -- settings row lock; gate DELETE waits for an in-flight accepted insert.
  lock table public.referral_financial_settings in share row exclusive mode;
  update public.referral_financial_settings set commissions_enabled=false where cluster='devnet';
  delete from public.referral_devnet_manual_gate;
  -- Keep activation timestamps/slots as historical evidence.
end
$close$;
select cluster,commissions_enabled from public.referral_financial_settings order by cluster;
commit;
