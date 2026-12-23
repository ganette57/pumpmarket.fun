-- Manual only. NOLOGIN and no password. No DEV hash exceptions are imported.
begin;
set local search_path=pg_catalog;
do $login$
declare approved_project text:=null;
  -- Fill ONLY with independently approved PROD signatures/definitions from 00.
  approved_functions jsonb:='[]'; item jsonb; routine record; relation record; allowed oid[]:=array[]::oid[]; who text;
begin
  if approved_project is distinct from 'lrzxrciozsujfpxbazmq' or current_user<>'postgres'
    then raise exception 'explicit PROD LOGIN approval required'; end if;
  if exists(select 1 from pg_roles where rolname='referral_financial_login_a') then raise exception 'LOGIN exists; do not overwrite'; end if;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_payout_execution_settings where enabled) then raise exception 'install only while closed'; end if;
  for item in select * from jsonb_array_elements(approved_functions) loop
    select p.*,pg_get_userbyid(p.proowner) owner,pg_get_function_result(p.oid) returns,l.lanname language,
      encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') hash into strict routine
      from pg_proc p join pg_language l on l.oid=p.prolang where p.oid=to_regprocedure(item->>'signature');
    if routine.prosecdef or routine.owner is distinct from 'postgres' or routine.hash is distinct from item->>'sha256'
      or routine.returns is distinct from item->>'return_type' or routine.language is distinct from item->>'language'
      then raise exception 'unapproved PROD routine definition'; end if;
    allowed:=array_append(allowed,routine.oid);
  end loop;
  create role referral_financial_login_a nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication connection limit 2 password null;
  if current_setting('server_version_num')::integer>=160000 then
    execute 'grant referral_attribution_verifier to referral_financial_login_a with inherit false, set true';
  else grant referral_attribution_verifier to referral_financial_login_a; end if;
  foreach who in array array['referral_attribution_verifier','referral_financial_login_a'] loop
    if exists(select 1 from pg_namespace n where n.nspname='extensions' and has_schema_privilege(who,n.oid,'USAGE')) then
      raise exception 'extensions USAGE forbidden'; end if;
    for relation in select c.*,n.oid schema_id from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname!~'^pg_' and n.nspname<>'information_schema' and c.relkind in ('r','p','v','m','S','f') loop
      if relation.relkind='S' then
        if has_schema_privilege(who,relation.schema_id,'USAGE') and has_sequence_privilege(who,relation.oid,'USAGE,SELECT,UPDATE') then raise exception 'unapproved sequence'; end if;
      elsif has_schema_privilege(who,relation.schema_id,'USAGE') and has_table_privilege(who,relation.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
        raise exception 'unapproved accessible relation: %',relation.relname;
      end if;
    end loop;
    for routine in select p.* from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname!~'^pg_' and n.nspname<>'information_schema' loop
      if has_function_privilege(who,routine.oid,'EXECUTE') and has_schema_privilege(who,routine.pronamespace,'USAGE')
        and not (routine.oid=any(allowed) or (who='referral_attribution_verifier'
          and routine.oid='public.referral_attribution_command(text,jsonb)'::regprocedure)) then
        raise exception 'unapproved callable routine: %',routine.oid::regprocedure; end if;
    end loop;
  end loop;
  if (select count(*) from pg_auth_members where member=(select oid from pg_roles where rolname='referral_financial_login_a'))<>1
    or exists(select 1 from pg_roles r where r.rolname<>'referral_attribution_verifier'
      and pg_has_role('referral_attribution_verifier',r.oid,'MEMBER')) then raise exception 'unexpected membership'; end if;
end $login$;
commit;
