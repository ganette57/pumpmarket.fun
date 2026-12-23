begin transaction read only;
do $checks$
declare obj record; checked integer := 0;
begin
  if (select count(*) from public.referral_financial_settings)<>1
    or not exists(select 1 from public.referral_financial_settings where cluster='mainnet-beta'
      and not commissions_enabled and commission_bps=3000 and minimum_payout_lamports>=10000000)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'fresh mainnet financial settings must remain disabled'; end if;
  if not exists(select 1 from public.referral_financial_origins where environment='production' and origin='https://funmarket.app')
    or not exists(select 1 from public.referral_attribution_clusters where cluster='mainnet-beta'
      and expected_genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') then raise exception 'mainnet origin or genesis mismatch'; end if;
  if pg_has_role('authenticator','referral_attribution_verifier','MEMBER') then raise exception 'unexpected JWT verifier capability'; end if;
  for obj in select c.oid,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in ('referral_financial_settings','referral_commissions','referral_payouts',
      'referral_payout_batches','referral_financial_identities','referral_financial_wallets','referral_wallet_proofs',
      'referral_financial_invites','referral_financial_captures','referral_financial_relationships','referral_wallet_challenges',
      'referral_wallet_eligibility','referral_payout_execution_settings','referral_payout_execution_intents',
      'referral_external_payout_packages','referral_admin_command_nonces', 'referral_payout_audit',
      'referral_verified_attributions','referral_indexer_transactions','referral_indexer_checkpoints',
      'referral_attribution_clusters','referral_attribution_audit','referral_financial_review_flags',
      'referral_financial_origins','referral_financial_admin_audit','referral_real_activity','referral_activity_jobs','referral_activity_sources') loop
    checked := checked + 1;
    if not (select relrowsecurity from pg_class where oid=obj.oid)
      or has_table_privilege('anon',obj.oid,'SELECT,INSERT,UPDATE,DELETE')
      or has_table_privilege('authenticated',obj.oid,'SELECT,INSERT,UPDATE,DELETE')
      or has_table_privilege('referral_attribution_verifier',obj.oid,'SELECT,INSERT,UPDATE,DELETE')
      then raise exception 'financial table boundary failed: %',obj.relname; end if;
  end loop;
  if checked <> 28 then raise exception 'expected exactly 28 financial tables, found %', checked; end if;
  if has_function_privilege('referral_attribution_verifier','public.referral_claim_payout_execution(jsonb)','EXECUTE')
    or has_function_privilege('referral_attribution_verifier','public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint)','EXECUTE')
    or has_function_privilege('service_role','public.referral_attribution_command(text,jsonb)','EXECUTE') then raise exception 'command roles overlap'; end if;
end $checks$;
select 'PASS_MAINNET_INSTALLED_CLOSED_NO_JWT_VERIFIER' as result;
rollback;
