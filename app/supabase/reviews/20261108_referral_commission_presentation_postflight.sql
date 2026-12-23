begin transaction read only;
do $$ declare role_name text; begin
  foreach role_name in array array['anon','authenticated','service_role','referral_attribution_verifier'] loop
    if has_function_privilege(role_name,'public.referral_activity_item(uuid)','EXECUTE')
      or has_function_privilege(role_name,'public.referral_activity_item_r51_base(uuid)','EXECUTE')
      or has_function_privilege(role_name,'public.referral_financial_admin_command_r51_base(text,jsonb,text)','EXECUTE')
      then raise exception 'R5.2 private helper exposed'; end if;
  end loop;
  if not has_function_privilege('service_role','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE')
    or has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE')
    or exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'R5.2 boundary or closed state differs'; end if;
end $$;
select 'PASS_R52_PRESENTATION_ONLY_FINANCE_CLOSED' as result;
rollback;
