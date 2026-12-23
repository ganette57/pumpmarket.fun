-- Operator only: select Supabase PROD lrzxrciozsujfpxbazmq explicitly.
-- One JSON result. Catalog metadata only; no RPC calls or business rows.
-- Inspect function definitions for unexpected literals before sharing the result.
begin transaction read only;
set local search_path = pg_catalog;
set local statement_timeout = '15s';

with recursive expected(signature) as (values
  ('public.apply_trade_to_market(text,integer,integer,bigint)'),
  ('public.contest_resolution(text,text,text,text)'),
  ('public.increment_market_contest_count(text)'),
  ('public.play_ensure_account_for_privy(text,text)')
), targets as (
  select signature, to_regprocedure(signature)::oid as oid from expected
), invokers as (
  select format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) signature, p.oid
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.prokind='f' and not p.prosecdef
    and exists (select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                where a.grantee=0 and a.privilege_type='EXECUTE')
), candidates as (
  select 'legacy' kind, signature, oid from targets
  union all
  select 'publicInvoker', signature, oid from invokers
), callers as (
  select oid,rolname from pg_roles where rolname in
    ('postgres','anon','authenticated','service_role','authenticator',
     'referral_attribution_verifier','referral_financial_login_a','referral_financial_login_b')
), role_tree(root, member) as (
  select oid,oid from callers
  union
  select t.root,g.roleid from role_tree t join pg_auth_members g on g.member=t.member
), details as (
  select c.kind,c.signature,jsonb_build_object(
    'signature',c.signature,'present',p.oid is not null,
    'owner',pg_get_userbyid(p.proowner),'language',l.lanname,
    'return_type',pg_get_function_result(p.oid),'securityDefiner',p.prosecdef,
    'definition',f.definition,'sha256',encode(sha256(convert_to(f.definition,'UTF8')),'hex'),
    'aclUsesDefault',p.proacl is null,
    'acl',coalesce((select jsonb_agg(jsonb_build_object(
      'grantee',case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
      'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
      order by a.grantee,a.grantor,a.privilege_type)
      from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a),'[]'::jsonb),
    'effectivePrivileges',coalesce((select jsonb_object_agg(r.rolname,jsonb_build_object(
      'schemaUsage',has_schema_privilege(r.oid,p.pronamespace,'USAGE'),
      'execute',has_function_privilege(r.oid,p.oid,'EXECUTE'),
      'grantOption',has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION')))
      from callers r where p.oid is not null),'{}'::jsonb),
    'catalogDependencies',coalesce((select jsonb_agg(jsonb_build_object(
        'direction',e.direction,'kind',e.kind,'type',i.type,'identity',i.identity)
      order by e.direction,i.identity)
      from (
        select 'uses'::text direction, d.deptype kind, d.refclassid classid,d.refobjid objid,d.refobjsubid subid
          from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid
        union all
        select 'usedBy',d.deptype,d.classid,d.objid,d.objsubid
          from pg_depend d where d.refclassid='pg_proc'::regclass and d.refobjid=p.oid
      ) e cross join lateral pg_identify_object(e.classid,e.objid,e.subid) i),'[]'::jsonb),
    'triggers',coalesce((select jsonb_agg(jsonb_build_object(
      'relation',t.tgrelid::regclass::text,'name',t.tgname,'enabled',t.tgenabled,
      'definition',pg_get_triggerdef(t.oid)) order by t.tgrelid,t.tgname)
      from pg_trigger t where t.tgfoid=p.oid),'[]'::jsonb),
    'possibleTextualCallers',coalesce((select jsonb_agg(q.oid::regprocedure::text order by q.oid::regprocedure::text)
      from pg_proc q join pg_namespace qn on qn.oid=q.pronamespace
      where c.kind='legacy' and q.oid<>p.oid and q.prokind in ('f','p')
        and qn.nspname !~ '^pg_' and qn.nspname<>'information_schema'
        and lower(q.prosrc) ~ ('(^|[^[:alnum:]_])'||p.proname||'([^[:alnum:]_]|$)')),'[]'::jsonb)
  ) as item
  from candidates c left join pg_proc p on p.oid=c.oid
  left join pg_language l on l.oid=p.prolang
  left join lateral (select pg_get_functiondef(p.oid) definition) f on p.oid is not null
)
select jsonb_build_object(
  'expectedProjectOperatorCheck','lrzxrciozsujfpxbazmq',
  'readOnly',current_setting('transaction_read_only')='on',
  'runAsPostgres',current_user='postgres',
  'serverVersion',current_setting('server_version_num'),
  'legacy',(select jsonb_agg(item order by signature) from details where kind='legacy'),
  'publicInvokers',(select coalesce(jsonb_agg(item order by signature),'[]'::jsonb) from details where kind='publicInvoker'),
  'roleMemberships',coalesce((select jsonb_agg(jsonb_build_object(
    'principal',m.rolname,'member',pg_get_userbyid(g.member),
    'role',pg_get_userbyid(g.roleid),'grantor',pg_get_userbyid(g.grantor),
    'inherit',g.inherit_option,'set',g.set_option,'admin',g.admin_option) order by m.rolname,g.roleid)
    from callers m join role_tree t on t.root=m.oid join pg_auth_members g on g.member=t.member),'[]'::jsonb),
  'publicSchemaUsage',coalesce((select jsonb_object_agg(r.rolname,has_schema_privilege(r.oid,n.oid,'USAGE'))
    from callers r cross join pg_namespace n where n.nspname='public'),'{}'::jsonb),
  'extensionsPublicUsage',exists(select 1 from pg_namespace n
    cross join lateral aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
    where n.nspname='extensions' and a.grantee=0 and a.privilege_type='USAGE')
) as r6_prod_legacy_rpc_diagnostic;

rollback;
