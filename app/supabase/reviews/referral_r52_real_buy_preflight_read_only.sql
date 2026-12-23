-- Operator: select funmarket-dev-clone (gvdgsulnogkmtdbwftcs) in SQL Editor.
-- Project label below is an operator target, NOT physical project discovery.
-- Catalog + public wallet pair only; no tokens, private keys or raw Privy DIDs.
begin transaction read only;
with expected(signature,body_hash) as (values
  ('public.referral_activity_item(uuid)','25fa0862b7fb9d1305e23bb713a1bdb92e15eabd0df0018fd060cccc7c963c0a'),
  ('public.referral_financial_admin_command(text,jsonb,text)','021209040fb4ffe47c8edcb14c2c23dfcb9bbd3ce83d526d27edcbf34b775149')
), definitions as (
  select coalesce(bool_and(p.oid is not null and p.prosecdef and pg_get_userbyid(p.proowner)='postgres'
    and p.proconfig=array['search_path=pg_catalog']
    and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.body_hash),false) ok
  from expected e left join pg_proc p on p.oid=to_regprocedure(e.signature)
), ready as (
  select e.* from public.referral_financial_wallets w
    cross join lateral public.referral_resolve_financial_attribution('devnet',w.wallet) e
  where e.eligibility_genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
), required_triggers(relation_name,trigger_name,function_name) as (values
  ('public.referral_financial_settings','referral_localhost_activation_guard','public.referral_localhost_activation_guard()'),
  ('public.referral_commissions','referral_devnet_manual_commission_guard','public.referral_devnet_manual_commission_guard()'),
  ('public.referral_commissions','referral_commission_attribution_guard','public.referral_guard_commission_attribution()')
), boundary as (
  select coalesce(bool_and(coalesce(not has_function_privilege(role_name,to_regprocedure(signature),'EXECUTE'),false)),false) ok
  from unnest(array['anon','authenticated','service_role','referral_attribution_verifier']) role_name
  cross join unnest(array['public.referral_activity_item(uuid)','public.referral_activity_item_r51_base(uuid)',
    'public.referral_financial_admin_command_r51_base(text,jsonb,text)']) signature
)
select jsonb_build_object(
  'operatorExpectedProject','gvdgsulnogkmtdbwftcs',
  'R52DefinitionsMatch',(select ok from definitions),
  'privateHelpersIsolated',(select ok from boundary),
  'adminRoleIsolated',has_function_privilege('service_role','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE')
    and not has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE'),
  'allCommissionsDisabled',not exists(select 1 from public.referral_financial_settings where commissions_enabled),
  'paymentsDisabledTreasuryEmpty',not exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null),
  'noManualAuthorizationOpen',not exists(select 1 from public.referral_devnet_manual_gate where expires_at>clock_timestamp()),
  'noAutomaticAuthorizationOpen',not exists(select 1 from public.referral_devnet_automatic_gate where enabled and expires_at>clock_timestamp()),
  'genesisMatches',exists(select 1 from public.referral_attribution_clusters where cluster='devnet' and expected_genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'),
  'programAndRateMatch',exists(select 1 from public.referral_financial_settings where cluster='devnet'
    and program_id='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ' and commission_bps=3000),
  'guardsEnabled',(select bool_and(exists(select 1 from pg_trigger t where t.tgrelid=to_regclass(r.relation_name)
    and t.tgname=r.trigger_name and t.tgfoid=to_regprocedure(r.function_name) and not t.tgisinternal and t.tgenabled in ('O','A'))) from required_triggers r),
  'gateRlsEnabled',coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.referral_devnet_automatic_gate')),false),
  'financialTablesIsolated',(select bool_and(not has_table_privilege(role_name,'public.'||table_name,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    from unnest(array['anon','authenticated','referral_attribution_verifier']) role_name
    cross join unnest(array['referral_commissions','referral_real_activity','referral_real_activity_details','referral_devnet_automatic_gate',
      'referral_payout_execution_settings','referral_financial_relationships']) table_name),
  'singleRelationship',(select count(*)=1 from public.referral_financial_relationships),
  'singleReadyWallet',(select count(*)=1 from ready),
  'pair',(select case when count(*)=1 then jsonb_build_object(
    'walletA',min(referrer_wallet),'walletB',min(referred_wallet),'eligibilityStartSlot',min(verified_slot),
    'differentVerifiedIdentities',bool_and(referrer_did<>referred_did)) else null end from ready)
) as preflight;
rollback;
