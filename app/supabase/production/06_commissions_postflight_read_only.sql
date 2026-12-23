begin transaction read only;
do $checks$
begin
  if not exists(select 1 from public.referral_financial_settings where cluster='mainnet-beta'
    and commissions_enabled and commission_bps=3000 and activation_at is not null and activation_slot>0) then
    raise exception 'commission activation missing'; end if;
  if (select count(*) from public.referral_payout_execution_settings)<>1
    or not exists(select 1 from public.referral_payout_execution_settings where cluster='mainnet-beta' and not enabled and treasury_wallet is null) then
    raise exception 'payments must be disabled with no treasury'; end if;
end $checks$;
select 'PASS_COMMISSIONS_ENABLED_PAYMENTS_DISABLED_TREASURY_EMPTY' as result;
rollback;
