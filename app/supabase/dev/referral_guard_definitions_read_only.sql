-- Select DEV gvdgsulnogkmtdbwftcs manually. Catalog only, no business data.
begin transaction read only;
select p.oid::regprocedure::text as signature,
  pg_get_userbyid(p.proowner) as owner,l.lanname as language,
  p.prosecdef as security_definer,p.proconfig as settings,
  pg_get_function_result(p.oid) as return_type,
  encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') as body_sha256,
  encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') as definition_sha256,
  pg_get_functiondef(p.oid) as definition,
  (select jsonb_agg(jsonb_build_object('table',t.tgrelid::regclass::text,
    'trigger',t.tgname,'enabled',t.tgenabled,'definition',pg_get_triggerdef(t.oid)))
    from pg_trigger t where t.tgfoid=p.oid and not t.tgisinternal) as triggers
from pg_proc p join pg_language l on l.oid=p.prolang
where p.oid in (
  to_regprocedure('public.referral_localhost_activation_guard()'),
  to_regprocedure('public.referral_devnet_manual_commission_guard()'))
order by p.oid::regprocedure::text;
rollback;
