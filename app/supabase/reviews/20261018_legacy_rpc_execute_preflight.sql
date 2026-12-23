-- READ ONLY. Save ALL results before installation, as postgres.
-- Does not call business RPCs. Also usable after installation for comparison.
-- Recovery is a separate guarded script: 20261018_legacy_rpc_execute_rollback.sql.
begin read only;

-- Pins identify the operator-reviewed funmarket-dev-clone definitions, not PROD.
with targets(signature,needed_role,reviewed_sha256) as (values
  ('public.apply_trade_to_market(text,integer,integer,bigint)',null::text,'2a1dcda58158076d11cc549e148d370379e9ec06352dfa0a2dc5876b0003755d'::text),
  ('public.contest_resolution(text,text,text,text)','anon','db9226e4efb84cc1662e755f316aa668501597e57710298358deaef81abdcbf2'::text),
  ('public.increment_market_contest_count(text)','service_role','12f1d0a1a64f2dd21846ea0c73d81633edbb65af6e67eb5b22db2632d29a4309'::text),
  ('public.play_ensure_account_for_privy(text,text)','service_role','ae7e20a411f0c2caca3caa970ede29702d274119d222272fc9e37b4b538dea94'::text)
)
select t.signature,p.oid,p.proowner,pg_catalog.pg_get_userbyid(p.proowner) as owner,
  p.prosecdef,p.proconfig,p.proacl as explicit_acl,
  pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid)) as definition_md5,
  pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.pg_get_functiondef(p.oid),'UTF8')),'hex') as definition_sha256,
  t.reviewed_sha256,
  pg_catalog.current_setting('server_encoding') as server_encoding,
  coalesce(pg_catalog.current_setting('server_encoding')='UTF8' and
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.pg_get_functiondef(p.oid),'UTF8')),'hex')=t.reviewed_sha256,false)
    as matches_operator_reviewed_definition,
  pg_catalog.pg_get_functiondef(p.oid) as definition,
  current_user='postgres' and p.proowner=pg_catalog.to_regrole('postgres')
    and p.prosecdef and p.prokind='f' and p.proacl is not null
    and (select count(*) from pg_catalog.aclexplode(p.proacl))=5
    and not exists (
      select 1 from unnest(array[0::oid,p.proowner,pg_catalog.to_regrole('anon')::oid,
        pg_catalog.to_regrole('authenticated')::oid,pg_catalog.to_regrole('service_role')::oid]) expected(grantee)
      where (select count(*) from pg_catalog.aclexplode(p.proacl) a where a.grantee=expected.grantee)<>1
    )
    and not exists (
      select 1 from pg_catalog.aclexplode(p.proacl) a
      where a.grantor<>p.proowner or a.privilege_type<>'EXECUTE' or a.is_grantable
        or a.grantee<>all(array[0::oid,p.proowner,pg_catalog.to_regrole('anon')::oid,
          pg_catalog.to_regrole('authenticated')::oid,pg_catalog.to_regrole('service_role')::oid])
    ) and not exists (
      select 1 from unnest(array['postgres','anon','authenticated','service_role']) r(name)
      where pg_catalog.to_regrole(r.name) is null
    ) as matches_confirmed_dev_baseline,
  r.rolname as checked_role,
  pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') as effective_execute,
  r.rolname='postgres' or coalesce(r.rolname=t.needed_role,false) as expected_after_hardening
from targets t
left join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(t.signature)
cross join pg_catalog.pg_roles r
where r.rolname in ('postgres','anon','authenticated','service_role','referral_attribution_verifier')
order by t.signature,r.rolname;

with targets(signature) as (values
  ('public.apply_trade_to_market(text,integer,integer,bigint)'),
  ('public.contest_resolution(text,text,text,text)'),
  ('public.increment_market_contest_count(text)'),
  ('public.play_ensure_account_for_privy(text,text)')
)
select t.signature,case when a.grantee=0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(a.grantee) end as grantee,
  pg_catalog.pg_get_userbyid(a.grantor) as grantor,a.privilege_type,a.is_grantable
from targets t join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(t.signature)
cross join lateral pg_catalog.aclexplode(p.proacl) a order by t.signature,grantee;

-- Catalog dependencies cannot rule out textual PL/pgSQL/dynamic SQL/external calls.
with targets(signature) as (values
  ('public.apply_trade_to_market(text,integer,integer,bigint)'),
  ('public.contest_resolution(text,text,text,text)'),
  ('public.increment_market_contest_count(text)'),
  ('public.play_ensure_account_for_privy(text,text)')
)
select t.signature,d.deptype,pg_catalog.pg_describe_object(d.classid,d.objid,d.objsubid) as dependent_object
from targets t join pg_catalog.pg_depend d on d.refclassid='pg_catalog.pg_proc'::regclass
  and d.refobjid=pg_catalog.to_regprocedure(t.signature) order by t.signature,dependent_object;

select r.rolname,r.rolsuper,r.rolinherit,r.rolcreaterole,r.rolcreatedb,r.rolcanlogin,r.rolbypassrls,
  pg_catalog.has_schema_privilege(r.oid,'public','USAGE') as public_schema_usage
from pg_catalog.pg_roles r
where r.rolname in ('postgres','anon','authenticated','service_role','authenticator','referral_attribution_verifier')
order by r.rolname;

select child.rolname as member_role,parent.rolname as parent_role,
  pg_catalog.pg_has_role(child.oid,parent.oid,'USAGE') as privileges_immediately_available
from pg_catalog.pg_roles child cross join pg_catalog.pg_roles parent
where child.rolname in ('anon','authenticated','service_role','referral_attribution_verifier')
  and child.oid<>parent.oid and pg_catalog.pg_has_role(child.oid,parent.oid,'MEMBER')
order by child.rolname,parent.rolname;

select '20261018_legacy_rpc_execute_rollback.sql' as recovery_script,
  'Restores PUBLIC, postgres, anon, authenticated, service_role EXECUTE, grantor postgres, no grant options. Review saved preflight first.' as recovery_scope;
rollback;
