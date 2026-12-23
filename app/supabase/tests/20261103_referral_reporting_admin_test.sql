-- Manual DEV after review, while CLOSED. One transaction; no external effects.
begin;
set local search_path=pg_catalog;
set local plpgsql.check_asserts=on;
do $test$
declare result jsonb; initial_minimum bigint;
begin
  assert not exists(select 1 from public.referral_financial_settings where commissions_enabled);
  assert has_function_privilege('referral_attribution_verifier','public.referral_attribution_command(text,jsonb)','EXECUTE');
  assert not has_function_privilege('referral_attribution_verifier','public.referral_attribution_command_c2_base(text,jsonb)','EXECUTE');
  assert not has_function_privilege('service_role','public.referral_attribution_command_c2_base(text,jsonb)','EXECUTE');
  assert not has_function_privilege('anon','public.referral_attribution_command(text,jsonb)','EXECUTE');
  assert not has_function_privilege('authenticated','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE');
  assert not has_function_privilege('anon','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE');
  assert not has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE');
  assert not has_function_privilege('service_role','public.referral_financial_block_reason(uuid)','EXECUTE');
  assert (select relrowsecurity from pg_class where oid='public.referral_financial_admin_audit'::regclass);
  assert not has_table_privilege('service_role','public.referral_financial_admin_audit','SELECT,INSERT,UPDATE,DELETE,TRUNCATE');
  assert not has_table_privilege('referral_attribution_verifier','public.referral_commissions','SELECT,INSERT,UPDATE,DELETE');
  result:=public.referral_financial_admin_command('overview','{"cluster":"devnet"}', 'did:privy:sql-admin-test');
  assert result->>'cluster'='devnet' and result->>'paymentExecutionEnabled'='false';
  assert jsonb_typeof(result->'commissions')='array' and jsonb_typeof(result->'batches')='array';
  begin
    perform public.referral_financial_admin_command('overview','{"cluster":"mainnet-beta"}', 'did:privy:sql-admin-test');
    raise exception 'mainnet accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.referral_financial_admin_command('overview','{"cluster":"devnet"}', 'client-wallet');
    raise exception 'unverified actor accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.referral_financial_admin_command('confirm_payment','{"cluster":"devnet"}', 'did:privy:sql-admin-test');
    raise exception 'execution action accepted';
  exception when raise_exception then if sqlerrm<>'unsupported financial admin action' then raise; end if; end;
  select minimum_payout_lamports into initial_minimum from public.referral_financial_settings where cluster='devnet';
  perform public.referral_financial_admin_command('set_minimum','{"cluster":"devnet","minimumLamports":"10000000"}', 'did:privy:sql-admin-test');
  assert (select minimum_payout_lamports=10000000 from public.referral_financial_settings where cluster='devnet');
  begin
    update public.referral_financial_admin_audit set action='tampered';
    raise exception 'audit update accepted';
  exception when insufficient_privilege then null; end;
  begin
    truncate public.referral_financial_admin_audit;
    raise exception 'audit truncate accepted';
  exception when insufficient_privilege then null; end;
  assert not exists(select 1 from public.referral_financial_settings where commissions_enabled);
end $test$;
rollback;
