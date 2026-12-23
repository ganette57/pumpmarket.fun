'use strict';
// Local deterministic generator; no writes, credentials or connections.
const fs=require('fs'),crypto=require('crypto');
const diagnostic=JSON.parse(fs.readFileSync(process.argv[2],'utf8'))[0].r6_prod_legacy_rpc_diagnostic;
for(const f of [...diagnostic.legacy,...diagnostic.publicInvokers]){
 if(crypto.createHash('sha256').update(f.definition).digest('hex')!==f.sha256)throw Error('Export hash mismatch: '+f.signature);
}
const quote=s=>"'"+s.replaceAll("'","''")+"'";
const baseline=diagnostic.legacy.map(f=>({signature:f.signature,sha256:f.sha256,
 allowed:f.signature.includes('apply_trade_to_market')?['postgres']:['postgres','service_role']}));
const expected=JSON.stringify(baseline).replaceAll("'","''");
function check(state) {
 return `do $guard$
declare item jsonb; p record; who text; grants text[]; expected text[];
begin
 if current_user<>'postgres' then raise exception 'postgres owner required'; end if;
 for item in select * from jsonb_array_elements('${expected}'::jsonb) loop
   select x.*,pg_get_userbyid(x.proowner) owner,
     encode(sha256(convert_to(pg_get_functiondef(x.oid),'UTF8')),'hex') hash
     into strict p from pg_proc x where x.oid=to_regprocedure(item->>'signature');
   if p.owner<>'postgres' or not p.prosecdef or p.hash<>item->>'sha256' then
     raise exception 'PROD RPC definition differs: %',item->>'signature'; end if;
   select array_agg((case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)::text order by
       (case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)::text collate "C")
     into grants from aclexplode(p.proacl) a;
   ${state==='before'?"expected:=array['PUBLIC','anon','authenticated','postgres','service_role'];":"select array_agg(value order by value collate \"C\") into expected from jsonb_array_elements_text(item->'allowed');"}
   if grants is distinct from expected or cardinality(grants)<>(select count(distinct a.grantee) from aclexplode(p.proacl) a)
     or exists(select 1 from aclexplode(p.proacl) a where a.grantor<>(select oid from pg_roles where rolname='postgres')
       or a.is_grantable or a.privilege_type<>'EXECUTE') then
     raise exception 'exact PROD ACL baseline differs: %',item->>'signature'; end if;
   ${state==='after'?`foreach who in array array['anon','authenticated','authenticator','service_role','postgres','referral_attribution_verifier','referral_financial_login_a','referral_financial_login_b'] loop
    if exists(select 1 from pg_roles where rolname=who) and
      has_function_privilege(who,p.oid,'EXECUTE') is distinct from (who=any(expected)) then
      raise exception 'unexpected effective EXECUTE for % on %',who,item->>'signature'; end if;
   end loop;`:""}
 end loop;
end $guard$;`;
}
const header="-- PROD ONLY lrzxrciozsujfpxbazmq. Owner confirms project in SQL Editor.\nbegin;\nset local lock_timeout='5s';\nset local search_path=pg_catalog;\n";
const revoke=baseline.map(f=>"revoke all on function "+f.signature+" from public,anon,authenticated,service_role;\n"+
 (f.allowed.includes('service_role')?"grant execute on function "+f.signature+" to service_role;":"")).join('\n');
const restore=baseline.map(f=>"grant execute on function "+f.signature+" to public,anon,authenticated,service_role;").join('\n');
const acknowledge=`do $$ declare approved_action text:=null; begin
 if approved_action is distinct from 'CUTOVER_VERIFIED_CONTEST_READY' then
 raise exception 'verified contest cutover readiness approval required'; end if; end $$;\n`;
const unsafe=`do $$ declare approved_action text:=null; begin
 if approved_action is distinct from 'RESTORE_REVIEWED_PUBLIC_RPC_ACCESS' then
 raise exception 'rollback reopens vulnerable PUBLIC RPC access; explicit incident approval required'; end if;
 if exists(select 1 from pg_roles where rolname in ('referral_attribution_verifier','referral_financial_login_a','referral_financial_login_b'))
 then raise exception 'financial roles must not exist for legacy PUBLIC rollback'; end if; end $$;\n`;
const allow=diagnostic.publicInvokers.map(f=>({signature:f.signature,sha256:f.sha256,owner:f.owner,
 return_type:f.return_type,language:f.language,securityDefiner:false}));
const out={
 '11_prod_rpc_permissions.sql':header+acknowledge+check('before')+'\n'+revoke+'\n'+check('after')+"\nnotify pgrst,'reload schema';\ncommit;\n",
 '12_prod_rpc_postflight_read_only.sql':header.replace('begin;','begin transaction read only;')+check('after')+"\nselect 'PASS_PROD_RPC_SERVICE_ONLY_AND_VERIFIER_ISOLATED' result;\nrollback;\n",
 '19_prod_rpc_emergency_rollback.sql':header+unsafe+check('after')+'\n'+restore+'\n'+check('before')+"\nnotify pgrst,'reload schema';\ncommit;\n",
 'prod-rpc-baseline.json':JSON.stringify(diagnostic,null,2)+'\n',
 'prod-invoker-allowlist.json':JSON.stringify(allow,null,2)+'\n',
};
// Canonical signatures/types are compared with search_path=pg_catalog (same as the diagnostic).
const login=fs.readFileSync('app/supabase/production/03_financial_login_guarded.sql','utf8')
 .replace("approved_project text:=null","approved_project text:='lrzxrciozsujfpxbazmq'")
 .replace("approved_functions jsonb:='[]'","approved_functions jsonb:='"+JSON.stringify(allow).replaceAll("'","''")+"'");
out['16_prod_financial_login_reviewed.sql']=login;
if(process.argv[3]==='names')console.log(JSON.stringify(Object.keys(out)));
else {const s=out[process.argv[3]];if(s===undefined)throw Error('Unknown artifact');process.stdout.write(JSON.stringify(s.slice(Number(process.argv[4]||0),Number(process.argv[5]||1000000))));}
