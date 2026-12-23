-- Emergency only before any financial role exists. Restores original PUBLIC ACL.
begin;
set local lock_timeout='5s';
set local search_path=pg_catalog;
do $$ declare approved_action text:=null; begin
  if current_user<>'postgres' or approved_action is distinct from 'RESTORE_PUBLIC_BEFORE_FINANCIAL_INSTALL' then
    raise exception 'explicit pre-financial rollback approval required'; end if;
  if exists(select 1 from pg_roles where rolname in ('referral_attribution_verifier','referral_financial_login_a','referral_financial_login_b')) then
    raise exception 'financial roles exist; preserve their isolation, do not restore PUBLIC'; end if;
end $$;
do $guard$
declare item jsonb; p record; who text; grants text[]; expected text[];
begin
 if current_user<>'postgres' then raise exception 'postgres owner required'; end if;
 for item in select * from jsonb_array_elements('[{"signature":"public.apply_trade_to_market(text,integer,integer,bigint)","sha256":"2a1dcda58158076d11cc549e148d370379e9ec06352dfa0a2dc5876b0003755d","allowed":["anon","authenticated","postgres","service_role"]},{"signature":"public.contest_resolution(text,text,text,text)","sha256":"db9226e4efb84cc1662e755f316aa668501597e57710298358deaef81abdcbf2","allowed":["anon","authenticated","postgres","service_role"]},{"signature":"public.increment_market_contest_count(text)","sha256":"12f1d0a1a64f2dd21846ea0c73d81633edbb65af6e67eb5b22db2632d29a4309","allowed":["anon","authenticated","postgres","service_role"]},{"signature":"public.play_ensure_account_for_privy(text,text)","sha256":"21ed3b504b59df1fae062857bf887208632965cc11246327bd830cc55dd3fd23","allowed":["anon","authenticated","postgres","service_role"]}]'::jsonb) loop
   select x.*,pg_get_userbyid(x.proowner) owner,
     encode(sha256(convert_to(pg_get_functiondef(x.oid),'UTF8')),'hex') hash
     into strict p from pg_proc x where x.oid=to_regprocedure(item->>'signature');
   if p.owner<>'postgres' or not p.prosecdef or p.hash<>item->>'sha256' then
     raise exception 'PROD RPC definition differs: %',item->>'signature'; end if;
   select array_agg((case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)::text order by
       (case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)::text collate "C")
     into grants from aclexplode(p.proacl) a;
   select array_agg(value order by value collate "C") into expected from jsonb_array_elements_text(item->'allowed');
   if grants is distinct from expected or cardinality(grants)<>(select count(distinct a.grantee) from aclexplode(p.proacl) a)
     or exists(select 1 from aclexplode(p.proacl) a where a.grantor<>(select oid from pg_roles where rolname='postgres')
       or a.is_grantable or a.privilege_type<>'EXECUTE') then
     raise exception 'exact PROD ACL baseline differs: %',item->>'signature'; end if;
   foreach who in array array['anon','authenticated','authenticator','service_role','postgres','referral_attribution_verifier','referral_financial_login_a','referral_financial_login_b'] loop
    if exists(select 1 from pg_roles where rolname=who) and
      has_function_privilege(who,p.oid,'EXECUTE') is distinct from (who=any(expected)) then
      raise exception 'unexpected effective EXECUTE for % on %',who,item->>'signature'; end if;
   end loop;
 end loop;
end $guard$;
grant execute on function public.apply_trade_to_market(text,integer,integer,bigint) to public;
grant execute on function public.contest_resolution(text,text,text,text) to public;
grant execute on function public.increment_market_contest_count(text) to public;
grant execute on function public.play_ensure_account_for_privy(text,text) to public;
do $guard$
declare item jsonb; p record; who text; grants text[]; expected text[];
begin
 if current_user<>'postgres' then raise exception 'postgres owner required'; end if;
 for item in select * from jsonb_array_elements('[{"signature":"public.apply_trade_to_market(text,integer,integer,bigint)","sha256":"2a1dcda58158076d11cc549e148d370379e9ec06352dfa0a2dc5876b0003755d","allowed":["anon","authenticated","postgres","service_role"]},{"signature":"public.contest_resolution(text,text,text,text)","sha256":"db9226e4efb84cc1662e755f316aa668501597e57710298358deaef81abdcbf2","allowed":["anon","authenticated","postgres","service_role"]},{"signature":"public.increment_market_contest_count(text)","sha256":"12f1d0a1a64f2dd21846ea0c73d81633edbb65af6e67eb5b22db2632d29a4309","allowed":["anon","authenticated","postgres","service_role"]},{"signature":"public.play_ensure_account_for_privy(text,text)","sha256":"21ed3b504b59df1fae062857bf887208632965cc11246327bd830cc55dd3fd23","allowed":["anon","authenticated","postgres","service_role"]}]'::jsonb) loop
   select x.*,pg_get_userbyid(x.proowner) owner,
     encode(sha256(convert_to(pg_get_functiondef(x.oid),'UTF8')),'hex') hash
     into strict p from pg_proc x where x.oid=to_regprocedure(item->>'signature');
   if p.owner<>'postgres' or not p.prosecdef or p.hash<>item->>'sha256' then
     raise exception 'PROD RPC definition differs: %',item->>'signature'; end if;
   select array_agg((case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)::text order by
       (case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)::text collate "C")
     into grants from aclexplode(p.proacl) a;
   expected:=array['PUBLIC','anon','authenticated','postgres','service_role'];
   if grants is distinct from expected or cardinality(grants)<>(select count(distinct a.grantee) from aclexplode(p.proacl) a)
     or exists(select 1 from aclexplode(p.proacl) a where a.grantor<>(select oid from pg_roles where rolname='postgres')
       or a.is_grantable or a.privilege_type<>'EXECUTE') then
     raise exception 'exact PROD ACL baseline differs: %',item->>'signature'; end if;

 end loop;
end $guard$;
notify pgrst,'reload schema';
commit;
