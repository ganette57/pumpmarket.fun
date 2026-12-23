-- Manual operator execution only. Catalog metadata, no business rows or secrets.
-- No grants, activation, role creation, schema installation or data migration.
begin transaction read only;
-- A PostgreSQL connection does not independently prove its Supabase project ref.
-- Operator must first select funmarket PROD (lrzxrciozsujfpxbazmq) in the dashboard.
do $catalog$
declare versions jsonb := '[]'; settings jsonb := '[]';
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null
    and exists(select 1 from pg_attribute where attrelid=to_regclass('supabase_migrations.schema_migrations') and attname='version' and not attisdropped) then
    execute 'select coalesce(jsonb_agg(version::text order by version::text),''[]''::jsonb) from supabase_migrations.schema_migrations' into versions;
  end if;
  if to_regclass('public.referral_financial_settings') is not null then
    execute 'select coalesce(jsonb_agg(jsonb_build_object(''cluster'',cluster,''commissionsEnabled'',commissions_enabled,''program'',program_id,''bps'',commission_bps)),''[]''::jsonb) from public.referral_financial_settings' into settings;
  end if;
  perform set_config('funmarket.preflight_versions',versions::text,true);
  perform set_config('funmarket.preflight_settings',settings::text,true);
end $catalog$;
select jsonb_build_object(
  'expectedProjectConfirmedManually','lrzxrciozsujfpxbazmq',
  'migrationVersions',current_setting('funmarket.preflight_versions')::jsonb,
  'existingFinancialSettings',current_setting('funmarket.preflight_settings')::jsonb,
  'dependencies',jsonb_build_object('plpgsql',exists(select 1 from pg_language where lanname='plpgsql'),
    'genRandomUuid',to_regprocedure('pg_catalog.gen_random_uuid()') is not null,
    'sha256',to_regprocedure('pg_catalog.sha256(bytea)') is not null,
    'publicSchema',to_regnamespace('public') is not null),
  'purpose','PROD baseline for a separate financial installation; not installation approval',
  'ownerIsPostgres',current_user='postgres',
  'postgresVersion',current_setting('server_version_num'),
  'publicInvokerDefinitions',(select coalesce(jsonb_agg(jsonb_build_object('signature',p.oid::regprocedure::text,
    'owner',pg_get_userbyid(p.proowner),'return_type',pg_get_function_result(p.oid),'language',l.lanname,
    'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')) order by p.oid::regprocedure::text),'[]'::jsonb)
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
    where n.nspname='public' and p.prokind='f' and not p.prosecdef and exists(
      select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')),
  'extensionsPublicUsage',(select exists(select 1 from aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
    where a.grantee=0 and a.privilege_type='USAGE') from pg_namespace n where n.nspname='extensions'),
  'roles',(select coalesce(jsonb_agg(jsonb_build_object('name',rolname,'login',rolcanlogin,
    'superuser',rolsuper,'bypassRls',rolbypassrls,'createRole',rolcreaterole,'inherit',rolinherit) order by rolname),'[]'::jsonb)
    from pg_catalog.pg_roles where rolname in ('anon','authenticated','service_role','authenticator',
      'referral_attribution_verifier','referral_financial_login_a','referral_financial_login_b')),
  'existingFinancialRelations',(select coalesce(jsonb_agg(c.relname order by c.relname),'[]'::jsonb)
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p') and c.relname in (
      'referral_financial_settings','referral_commissions','referral_payout_batches','referral_payouts','referral_payout_audit',
      'referral_verified_attributions','referral_indexer_transactions','referral_indexer_checkpoints',
      'referral_financial_identities','referral_financial_wallets','referral_wallet_proofs','referral_financial_invites',
      'referral_financial_captures','referral_financial_relationships','referral_wallet_challenges','referral_attribution_clusters',
      'referral_wallet_eligibility','referral_attribution_audit','referral_financial_review_flags','referral_financial_origins',
      'referral_financial_admin_audit','referral_admin_command_nonces','referral_payout_execution_settings','referral_payout_execution_intents',
      'referral_external_payout_packages','referral_real_activity','referral_activity_jobs','referral_activity_sources','referral_real_activity_details')),
  'reportingVersions',jsonb_build_object(
    'r51',to_regprocedure('public.referral_attribution_command_r5_base(text,jsonb)') is not null,
    'r52',to_regprocedure('public.referral_activity_item_r51_base(uuid)') is not null),
  'publicExecutableDefiners',(select coalesce(jsonb_agg(jsonb_build_object(
      'signature',p.oid::regprocedure::text,'owner',pg_get_userbyid(p.proowner),'returnType',pg_get_function_result(p.oid),
      'sha256',encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')) order by p.oid::regprocedure::text),'[]'::jsonb)
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prokind='f' and p.prosecdef and exists(
      select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')),
  'financialVerifierMemberships',(select coalesce(jsonb_agg(jsonb_build_object('member',pg_get_userbyid(m.member),
    'role',pg_get_userbyid(m.roleid))),'[]'::jsonb) from pg_catalog.pg_auth_members m
    where pg_get_userbyid(m.member) in ('referral_attribution_verifier','referral_financial_login_a','referral_financial_login_b')
      or pg_get_userbyid(m.roleid)='referral_attribution_verifier')
) as referral_production_preflight;
rollback;
