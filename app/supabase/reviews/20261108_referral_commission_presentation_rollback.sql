-- Restores R5.1 reporting only. No history/ledger removal, no activation.
begin;
set local lock_timeout='5s';
do $$ begin
  if current_user<>'postgres' or to_regprocedure('public.referral_activity_item_r51_base(uuid)') is null
    or to_regprocedure('public.referral_financial_admin_command_r51_base(text,jsonb,text)') is null
    or exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'closed R5.2 baseline required'; end if;
end $$;
drop function public.referral_financial_admin_command(text,jsonb,text);
alter function public.referral_financial_admin_command_r51_base(text,jsonb,text) rename to referral_financial_admin_command;
grant execute on function public.referral_financial_admin_command(text,jsonb,text) to service_role;
drop function public.referral_activity_item(uuid);
alter function public.referral_activity_item_r51_base(uuid) rename to referral_activity_item;
notify pgrst,'reload schema';
commit;
