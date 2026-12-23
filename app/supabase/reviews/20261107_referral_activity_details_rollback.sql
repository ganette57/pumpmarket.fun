-- Optional immediate installation recovery ONLY while the new metadata table is
-- empty. If populated, roll back the application only and retain the evidence.
begin;
set local lock_timeout='5s';
do $$ begin
  if current_user<>'postgres' or to_regprocedure('public.referral_attribution_command_r5_base(text,jsonb)') is null
    or to_regprocedure('public.referral_financial_admin_command_r5_base(text,jsonb,text)') is null
    or to_regprocedure('public.referral_record_real_activity_r5_base(jsonb)') is null
    or exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'closed R5.1 baseline required'; end if;
end $$;
lock table public.referral_real_activity_details in access exclusive mode;
do $$ begin if exists(select 1 from public.referral_real_activity_details) then raise exception 'retain verified evidence: application rollback only'; end if; end $$;
drop function public.referral_attribution_command(text,jsonb);
alter function public.referral_attribution_command_r5_base(text,jsonb) rename to referral_attribution_command;
grant execute on function public.referral_attribution_command(text,jsonb) to referral_attribution_verifier;
drop function public.referral_financial_admin_command(text,jsonb,text);
alter function public.referral_financial_admin_command_r5_base(text,jsonb,text) rename to referral_financial_admin_command;
grant execute on function public.referral_financial_admin_command(text,jsonb,text) to service_role;
drop function public.referral_record_real_activity(jsonb);
alter function public.referral_record_real_activity_r5_base(jsonb) rename to referral_record_real_activity;
grant execute on function public.referral_record_real_activity(jsonb) to service_role;
drop function public.referral_missing_activity_details(text,text,text,text);
drop function public.referral_activity_item(uuid);
drop table public.referral_real_activity_details;
notify pgrst,'reload schema';
commit;
