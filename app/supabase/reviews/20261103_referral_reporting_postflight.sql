-- READ ONLY: run manually only on the approved DEV project after installation.
begin read only;
select jsonb_build_object(
  'all_commissions_disabled',not exists(select 1 from public.referral_financial_settings where commissions_enabled),
  'verifier_command',has_function_privilege('referral_attribution_verifier','public.referral_attribution_command(text,jsonb)','EXECUTE'),
  'verifier_cannot_delegate',not has_function_privilege('referral_attribution_verifier','public.referral_attribution_command_c2_base(text,jsonb)','EXECUTE'),
  'verifier_cannot_admin',not has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE'),
  'anon_cannot_admin',not has_function_privilege('anon','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE'),
  'authenticated_cannot_admin',not has_function_privilege('authenticated','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE'),
  'service_admin_rpc',has_function_privilege('service_role','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE'),
  'verifier_no_ledger_select',not has_table_privilege('referral_attribution_verifier','public.referral_commissions','SELECT'),
  'admin_audit_rls',(select relrowsecurity from pg_class where oid='public.referral_financial_admin_audit'::regclass),
  'admin_audit_no_direct_access',not has_table_privilege('service_role','public.referral_financial_admin_audit','SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'append_only_audit_triggers',(select count(*)=2 from pg_trigger where tgrelid='public.referral_financial_admin_audit'::regclass
    and not tgisinternal and tgenabled='O' and tgfoid='public.referral_attribution_immutable()'::regprocedure)
) as financial_reporting_checks;
rollback;
