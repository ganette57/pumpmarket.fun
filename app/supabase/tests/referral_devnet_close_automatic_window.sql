begin;
update public.referral_financial_settings set commissions_enabled=false where cluster='devnet';
update public.referral_devnet_automatic_gate set enabled=false;
select 'PASS_DEV_COMMISSIONS_CLOSED_HISTORY_PRESERVED' as result;
commit;
