begin transaction read only;
do $$ declare role_name text; begin
  if not (select relrowsecurity from pg_class where oid='public.referral_real_activity_details'::regclass) then raise exception 'details RLS required'; end if;
  foreach role_name in array array['anon','authenticated','service_role','referral_attribution_verifier'] loop
    if has_table_privilege(role_name,'public.referral_real_activity_details','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_function_privilege(role_name,'public.referral_activity_item(uuid)','EXECUTE')
      or has_function_privilege(role_name,'public.referral_attribution_command_r5_base(text,jsonb)','EXECUTE')
      or has_function_privilege(role_name,'public.referral_financial_admin_command_r5_base(text,jsonb,text)','EXECUTE')
      then raise exception 'activity details privilege boundary failed'; end if;
  end loop;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'commissions/payments must remain disabled, treasury empty'; end if;
  if not has_function_privilege('referral_attribution_verifier','public.referral_attribution_command(text,jsonb)','EXECUTE')
    or has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE')
    then raise exception 'user/admin roles overlap'; end if;
end $$;
select 'PASS_R51_DETAILS_CLOSED_AND_ISOLATED' as result;
rollback;
