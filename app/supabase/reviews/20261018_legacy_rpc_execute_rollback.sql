-- RECOVERY ONLY, NOT INSTALLATION. Requires separate approval.
-- Restores the EXACT operator-confirmed original explicit grants/grantor/options.
-- Reopens PUBLIC exposure: verifier must be absent or disabled/uncredentialed first.
-- Compare saved preflight bodies/owners/dependencies before approving recovery.
-- Operator-approved funmarket-dev-clone pins, identical to forward SQL. DEV only.
begin;

do $rollback_preflight$
declare
  target record;
  routine record;
  snapshot jsonb := '[]'::jsonb;
  role_name text;
begin
  if current_user <> 'postgres' then raise exception 'run recovery as postgres'; end if;
  if pg_catalog.current_setting('server_encoding') <> 'UTF8' then
    raise exception 'reviewed DEV definition hashes require UTF8 server encoding';
  end if;
  foreach role_name in array array['postgres','anon','authenticated','service_role'] loop
    if pg_catalog.to_regrole(role_name) is null then raise exception 'required role missing: %',role_name; end if;
  end loop;
  -- Validate ALL targets before changing ANY grants. Intervening ACL drift aborts.
  for target in select * from (values
    ('public.apply_trade_to_market(text,integer,integer,bigint)',null::text,'2a1dcda58158076d11cc549e148d370379e9ec06352dfa0a2dc5876b0003755d'::text),
    ('public.contest_resolution(text,text,text,text)','anon','db9226e4efb84cc1662e755f316aa668501597e57710298358deaef81abdcbf2'::text),
    ('public.increment_market_contest_count(text)','service_role','12f1d0a1a64f2dd21846ea0c73d81633edbb65af6e67eb5b22db2632d29a4309'::text),
    ('public.play_ensure_account_for_privy(text,text)','service_role','ae7e20a411f0c2caca3caa970ede29702d274119d222272fc9e37b4b538dea94'::text)
  ) targets(signature,needed_role,reviewed_sha256) loop
    select p.* into routine from pg_catalog.pg_proc p where p.oid=pg_catalog.to_regprocedure(target.signature);
    if not found then raise exception 'exact legacy signature missing: %',target.signature; end if;
    if routine.proowner <> pg_catalog.to_regrole('postgres') or not routine.prosecdef or routine.prokind <> 'f' then
      raise exception 'unexpected recovery function owner/type: %',target.signature;
    end if;
    if target.reviewed_sha256 is null or target.reviewed_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception 'missing independently reviewed definition SHA-256: %',target.signature;
    end if;
    if pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      pg_catalog.pg_get_functiondef(routine.oid),'UTF8')),'hex') <> target.reviewed_sha256 then
      raise exception 'operator-reviewed recovery definition mismatch: %',target.signature;
    end if;
    if routine.proacl is null or (select count(*) from pg_catalog.aclexplode(routine.proacl)) <>
      (case when target.needed_role is null then 1 else 2 end) or exists (
        select 1 from unnest(array_remove(array[routine.proowner,pg_catalog.to_regrole(target.needed_role)::oid],null::oid)) expected(grantee)
        where (select count(*) from pg_catalog.aclexplode(routine.proacl) a where a.grantee=expected.grantee) <> 1
      ) or exists (
        select 1 from pg_catalog.aclexplode(routine.proacl) a
        where a.grantor <> routine.proowner or a.privilege_type <> 'EXECUTE' or a.is_grantable
          or (a.grantee <> routine.proowner and a.grantee is distinct from pg_catalog.to_regrole(target.needed_role)::oid)
      ) then raise exception 'unexpected hardened ACL; reconcile changes before recovery: %',target.signature; end if;
    snapshot := snapshot || jsonb_build_array(jsonb_build_object(
      'signature',target.signature,'oid',routine.oid,'owner',routine.proowner,
      'definition_sha256',target.reviewed_sha256));
  end loop;
  perform pg_catalog.set_config('funmarket.rpc_recovery_before',snapshot::text,true);
end;
$rollback_preflight$;

-- The postgres owner grant is already present. These restore all four other grants
-- on each function, including explicit anon/authenticated/service_role entries.
grant execute on function public.apply_trade_to_market(text,integer,integer,bigint) to public,anon,authenticated,service_role;
grant execute on function public.contest_resolution(text,text,text,text) to public,anon,authenticated,service_role;
grant execute on function public.increment_market_contest_count(text) to public,anon,authenticated,service_role;
grant execute on function public.play_ensure_account_for_privy(text,text) to public,anon,authenticated,service_role;

do $rollback_postflight$
declare
  saved jsonb;
  routine record;
  role_name text;
begin
  for saved in select value from jsonb_array_elements(
    pg_catalog.current_setting('funmarket.rpc_recovery_before')::jsonb) loop
    select p.* into routine from pg_catalog.pg_proc p where p.oid=pg_catalog.to_regprocedure(saved->>'signature');
    if not found then raise exception 'function disappeared'; end if;
    if routine.oid <> (saved->>'oid')::oid or routine.proowner <> (saved->>'owner')::oid
      or pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        pg_catalog.pg_get_functiondef(routine.oid),'UTF8')),'hex') <> (saved->>'definition_sha256') then
      raise exception 'function changed during recovery';
    end if;
    if routine.proacl is null or (select count(*) from pg_catalog.aclexplode(routine.proacl)) <> 5 or exists (
      select 1 from unnest(array[0::oid,routine.proowner,pg_catalog.to_regrole('anon')::oid,
        pg_catalog.to_regrole('authenticated')::oid,pg_catalog.to_regrole('service_role')::oid]) expected(grantee)
      where (select count(*) from pg_catalog.aclexplode(routine.proacl) a where a.grantee=expected.grantee) <> 1
    ) or exists (
      select 1 from pg_catalog.aclexplode(routine.proacl) a
      where a.grantor <> routine.proowner or a.privilege_type <> 'EXECUTE' or a.is_grantable
        or a.grantee <> all(array[0::oid,routine.proowner,pg_catalog.to_regrole('anon')::oid,
          pg_catalog.to_regrole('authenticated')::oid,pg_catalog.to_regrole('service_role')::oid])
    ) then raise exception 'original ACL not restored: %',saved->>'signature'; end if;
    foreach role_name in array array['postgres','anon','authenticated','service_role','referral_attribution_verifier'] loop
      if pg_catalog.to_regrole(role_name) is not null and not
        pg_catalog.has_function_privilege(pg_catalog.to_regrole(role_name)::oid,routine.oid,'EXECUTE') then
        raise exception 'original effective PUBLIC access not restored for %',role_name;
      end if;
    end loop;
  end loop;
end;
$rollback_postflight$;
select 'PASS: original explicit ACLs/grantor/options restored; PUBLIC exposure reopened' as result;
commit;
