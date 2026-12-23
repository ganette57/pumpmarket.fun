-- PROPOSED; LOCAL PREPARATION ONLY. Run separately, as postgres, before Phase C.
-- Save read-only preflight results and review the companion rollback first.
-- Operator must confirm no external/database-only apply_trade_to_market caller.
-- Only EXECUTE ACLs on these FOUR EXACT signatures change. No business RPC calls.
-- Operator-approved funmarket-dev-clone SHA-256 pins; NOT approval for PROD.
-- Never auto-pin current live definitions. pgcrypto digest(text) uses server bytes;
-- requiring UTF8 makes core sha256(convert_to(definition,'UTF8')) equivalent.
begin;

do $preflight$
declare
  target record;
  routine record;
  verifier record;
  snapshot jsonb := '[]'::jsonb;
  role_name text;
begin
  -- Pin original owner/grantor as well as ACL, for exact recovery.
  if current_user <> 'postgres' then raise exception 'run this reviewed migration as postgres'; end if;
  if pg_catalog.current_setting('server_encoding') <> 'UTF8' then
    raise exception 'reviewed DEV definition hashes require UTF8 server encoding';
  end if;
  foreach role_name in array array['postgres','anon','authenticated','service_role'] loop
    if pg_catalog.to_regrole(role_name) is null then raise exception 'required role missing: %',role_name; end if;
  end loop;
  select * into verifier from pg_catalog.pg_roles where rolname='referral_attribution_verifier';
  if found and (verifier.rolsuper or verifier.rolbypassrls or verifier.rolcreaterole
    or verifier.rolcreatedb or verifier.rolcanlogin or verifier.rolinherit) then
    raise exception 'financial verifier has unexpected role attributes';
  end if;
  if pg_catalog.to_regrole('referral_attribution_verifier') is not null and exists (
    select 1 from pg_catalog.pg_roles r
    where r.oid <> pg_catalog.to_regrole('referral_attribution_verifier')
      and pg_catalog.pg_has_role(pg_catalog.to_regrole('referral_attribution_verifier'),r.oid,'MEMBER')
  ) then raise exception 'financial verifier has unexpected parent memberships'; end if;

  for target in select * from (values
    ('public.apply_trade_to_market(text,integer,integer,bigint)','2a1dcda58158076d11cc549e148d370379e9ec06352dfa0a2dc5876b0003755d'::text),
    ('public.contest_resolution(text,text,text,text)','db9226e4efb84cc1662e755f316aa668501597e57710298358deaef81abdcbf2'::text),
    ('public.increment_market_contest_count(text)','12f1d0a1a64f2dd21846ea0c73d81633edbb65af6e67eb5b22db2632d29a4309'::text),
    ('public.play_ensure_account_for_privy(text,text)','ae7e20a411f0c2caca3caa970ede29702d274119d222272fc9e37b4b538dea94'::text)
  ) targets(signature,reviewed_sha256) loop
    select p.* into routine from pg_catalog.pg_proc p where p.oid=pg_catalog.to_regprocedure(target.signature);
    if not found then raise exception 'exact legacy signature missing: %',target.signature; end if;
    if not routine.prosecdef or routine.prokind <> 'f'
      or routine.proowner <> pg_catalog.to_regrole('postgres') then
      raise exception 'unexpected function type/owner: %',target.signature;
    end if;
    if target.reviewed_sha256 is null or target.reviewed_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception 'missing independently reviewed definition SHA-256: %',target.signature;
    end if;
    if pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      pg_catalog.pg_get_functiondef(routine.oid),'UTF8')),'hex') <> target.reviewed_sha256 then
      raise exception 'operator-reviewed definition mismatch: %',target.signature;
    end if;
    -- Confirmed DEV baseline: precisely PUBLIC, postgres, anon, authenticated,
    -- service_role; EXECUTE granted by postgres, no grant options. Order immaterial.
    if routine.proacl is null or
      (select count(*) from pg_catalog.aclexplode(routine.proacl)) <> 5 or exists (
        select 1 from unnest(array[0::oid,routine.proowner,pg_catalog.to_regrole('anon')::oid,
          pg_catalog.to_regrole('authenticated')::oid,pg_catalog.to_regrole('service_role')::oid]) expected(grantee)
        where (select count(*) from pg_catalog.aclexplode(routine.proacl) a where a.grantee=expected.grantee) <> 1
      ) or exists (
        select 1 from pg_catalog.aclexplode(routine.proacl) a
        where a.grantor <> routine.proowner or a.privilege_type <> 'EXECUTE' or a.is_grantable
          or a.grantee <> all(array[0::oid,routine.proowner,
            pg_catalog.to_regrole('anon')::oid,pg_catalog.to_regrole('authenticated')::oid,
            pg_catalog.to_regrole('service_role')::oid])
      ) then raise exception 'unexpected confirmed DEV ACL baseline: %',target.signature; end if;
    snapshot := snapshot || jsonb_build_array(jsonb_build_object(
      'signature',target.signature,'oid',routine.oid,'owner',routine.proowner,
      'definition_sha256',target.reviewed_sha256,
      'acl_before',routine.proacl::text));
  end loop;
  perform pg_catalog.set_config('funmarket.rpc_permissions_before',snapshot::text,true);
end;
$preflight$;

revoke execute on function public.apply_trade_to_market(text,integer,integer,bigint) from public,anon,authenticated,service_role;
revoke execute on function public.contest_resolution(text,text,text,text) from public,authenticated,service_role;
revoke execute on function public.increment_market_contest_count(text) from public,anon,authenticated;
revoke execute on function public.play_ensure_account_for_privy(text,text) from public,anon,authenticated;

-- Required explicit grants already exist in the confirmed baseline.
grant execute on function public.contest_resolution(text,text,text,text) to anon;
grant execute on function public.increment_market_contest_count(text) to service_role;
grant execute on function public.play_ensure_account_for_privy(text,text) to service_role;

do $postflight$
declare
  saved jsonb;
  routine record;
  role_name text;
  needed_role text;
begin
  for saved in select value from jsonb_array_elements(
    pg_catalog.current_setting('funmarket.rpc_permissions_before')::jsonb) loop
    select p.* into routine from pg_catalog.pg_proc p where p.oid=pg_catalog.to_regprocedure(saved->>'signature');
    if not found then raise exception 'function disappeared'; end if;
    if routine.oid <> (saved->>'oid')::oid or routine.proowner <> (saved->>'owner')::oid
      or pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        pg_catalog.pg_get_functiondef(routine.oid),'UTF8')),'hex') <> (saved->>'definition_sha256') then
      raise exception 'function definition or owner changed';
    end if;
    needed_role := case saved->>'signature'
      when 'public.contest_resolution(text,text,text,text)' then 'anon'
      when 'public.apply_trade_to_market(text,integer,integer,bigint)' then null
      else 'service_role' end;
    if routine.proacl is null or (select count(*) from pg_catalog.aclexplode(routine.proacl)) <>
      (case when needed_role is null then 1 else 2 end) or exists (
        select 1 from unnest(array_remove(array[routine.proowner,pg_catalog.to_regrole(needed_role)::oid],null::oid)) expected(grantee)
        where (select count(*) from pg_catalog.aclexplode(routine.proacl) a where a.grantee=expected.grantee) <> 1
      ) or exists (
        select 1 from pg_catalog.aclexplode(routine.proacl) a
        where a.grantor <> routine.proowner or a.privilege_type <> 'EXECUTE' or a.is_grantable
          or (a.grantee <> routine.proowner and a.grantee is distinct from pg_catalog.to_regrole(needed_role)::oid)
      ) then raise exception 'unexpected hardened ACL: %',saved->>'signature'; end if;
    foreach role_name in array array['postgres','anon','authenticated','service_role','referral_attribution_verifier'] loop
      if pg_catalog.to_regrole(role_name) is not null and
        pg_catalog.has_function_privilege(pg_catalog.to_regrole(role_name)::oid,routine.oid,'EXECUTE')
          is distinct from (role_name='postgres' or coalesce(role_name=needed_role,false)) then
        raise exception 'unexpected effective EXECUTE for % on %',role_name,saved->>'signature';
      end if;
    end loop;
  end loop;
end;
$postflight$;

select pg_catalog.current_setting('funmarket.rpc_permissions_before')::jsonb as permissions_before,
  'PASS: exact ACL/effective privilege matrix; definitions/owners/OIDs unchanged' as result,
  'Recovery: reviews/20261018_legacy_rpc_execute_rollback.sql' as recovery;
commit;
