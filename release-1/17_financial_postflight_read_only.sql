begin transaction read only;
set local search_path=pg_catalog;
do $check$
declare who text; table_oid oid; function_oid oid;
begin
  foreach who in array array['anon','authenticated','service_role','referral_attribution_verifier','referral_financial_login_a'] loop
    if exists(select 1 from pg_roles where rolname=who) then
      foreach table_oid in array array['public.referral_program_discovery'::regclass::oid] loop
        if not(select relrowsecurity from pg_class where oid=table_oid)
          or exists(select 1 from pg_policy where polrelid=table_oid)
          or has_table_privilege(who,table_oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
          raise exception 'direct discovery access forbidden: %',who; end if;
      end loop;
      foreach function_oid in array array['public.referral_program_discovery_command(text,jsonb)'::regprocedure::oid] loop
        if has_function_privilege(who,function_oid,'EXECUTE') is distinct from (who='service_role') then
          raise exception 'unexpected discovery EXECUTE: %',who; end if;
      end loop;
    end if;
  end loop;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    or exists(select 1 from public.referral_program_discovery) then raise exception 'installation must remain closed, discovery idle, treasury absent'; end if;
end $check$;
select 'PASS_RELEASE1_CLOSED_AND_ISOLATED' result;
rollback;
