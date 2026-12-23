-- Manual only. NOLOGIN and no password. No DEV hash exceptions are imported.
begin;
set local search_path=pg_catalog;
do $login$
declare approved_project text:='lrzxrciozsujfpxbazmq';
  -- Fill ONLY with independently approved PROD signatures/definitions from 00.
  approved_functions jsonb:='[{"signature":"public.fp_referral_code_for(text)","sha256":"1824457b5a9aaaee535b0541274066b2694faa47e4ed3ff808d07f6c929c60bd","owner":"postgres","return_type":"text","language":"plpgsql","securityDefiner":false},{"signature":"public.play_cost_for_shares(numeric, numeric, numeric, numeric)","sha256":"c08e5ce3f6bc74719888bb1ff31f04c31ba78fa45ada0b01a81365a2efc60d48","owner":"postgres","return_type":"numeric","language":"sql","securityDefiner":false},{"signature":"public.play_implied_probs(numeric[])","sha256":"730cb8bc37716fb1cdce5d2ea8b958826d13f9569a545062eaf4e216af5416ba","owner":"postgres","return_type":"numeric[]","language":"sql","securityDefiner":false},{"signature":"public.play_normalize_wallet(text)","sha256":"92911bb7ee0d0c79d8508ff94063f40cd1bec3d62a1ef767fa029e90fd9d14af","owner":"postgres","return_type":"text","language":"sql","securityDefiner":false},{"signature":"public.play_shares_for_stake(numeric, numeric, numeric, numeric)","sha256":"76da716bac7caa58c09d940c8d89b7f8a563f0aa1df52cd37e7900740cd9309e","owner":"postgres","return_type":"numeric","language":"plpgsql","securityDefiner":false},{"signature":"public.play_week_start(timestamp with time zone)","sha256":"70625744c139c5954ee79b859f1d88cd7f00410653ae324e47cba895b4ce9d43","owner":"postgres","return_type":"timestamp with time zone","language":"sql","securityDefiner":false},{"signature":"public.set_updated_at()","sha256":"52f055ec3aefb6fea51c908c7030def120ef6395041e622e13b31704590fea39","owner":"postgres","return_type":"trigger","language":"plpgsql","securityDefiner":false},{"signature":"public.sync_binary_outcome_supplies()","sha256":"8bf49ca12202bf3d369c360f2e7e5e18ad8cda3a905200ca2f782a045bff1586","owner":"postgres","return_type":"trigger","language":"plpgsql","securityDefiner":false}]'; item jsonb; routine record; relation record; allowed oid[]:=array[]::oid[]; who text;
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
