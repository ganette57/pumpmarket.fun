'use strict';
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const {PGlite}=require(process.argv[2]);
const root=path.resolve(__dirname,'../..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const snapshot=JSON.parse(read('release-1/prod-rpc-baseline.json'));
const isolate=read('release-1/00_referral_role_isolation.sql').replace('approved_action text:=null',"approved_action text:='ISOLATE_REFERRAL_KEEP_EXISTING_CALLERS'");
const install=read('app/supabase/production/01_referral_mainnet_install.sql').replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'");
const rollback=read('release-1/00_referral_role_rollback.sql').replace('approved_action text:=null',"approved_action text:='RESTORE_PUBLIC_BEFORE_FINANCIAL_INSTALL'");
(async()=>{const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit;
 create table public.play_accounts(wallet_address text,privy_user_id text,updated_at timestamptz);
 create table public.markets(market_address text primary key,resolved boolean,resolution_status text,contest_deadline timestamptz,
 contested boolean,contest_count int,contested_at timestamptz,contested_note text,contested_proof_url text,contested_proof_image text,
 outcome_supplies jsonb,market_type int,yes_supply int,no_supply int,total_volume bigint,updated_at timestamptz);
 create table public.market_disputes(id bigint generated always as identity,market_address text,disputor text,note text,proof_url text,proof_image text,proof_note text,created_at timestamptz default now());
 grant insert,update,delete,truncate on public.markets to anon,authenticated;
 create policy "Public update markets (MVP)" on public.markets for update to anon,authenticated using(true) with check(true);
 create policy "public propose resolution" on public.markets for update to anon,authenticated using(true) with check(true);
 alter table public.market_disputes enable row level security;
 grant insert,update,delete,truncate on public.market_disputes to anon,authenticated;`);
 for(const f of [...snapshot.legacy,...snapshot.publicInvokers]){
  await db.exec(f.definition);await db.exec('grant execute on function '+f.signature+' to anon,authenticated,service_role');
 }
 await assert.rejects(db.exec(install),/financial verifier can execute an unrelated SECURITY DEFINER RPC/);await db.exec('rollback');
 assert.equal((await db.query("select to_regclass('public.referral_financial_settings') r")).rows[0].r,null);
 console.log('PASS actual Phase C guard refuses PUBLIC legacy privilege; complete failed install rolls back');
 await assert.rejects(db.exec(read('release-1/00_referral_role_isolation.sql')),/approval required/);await db.exec('rollback');
 await db.exec(isolate);await db.exec(read('release-1/00_referral_role_postflight.sql'));
 for(const f of snapshot.legacy){
  for(const role of ['anon','authenticated','service_role','postgres'])assert.equal((await db.query('select has_function_privilege($1,to_regprocedure($2),\'EXECUTE\') ok',[role,f.signature])).rows[0].ok,true);
 }
 assert.equal((await db.query("select relrowsecurity from pg_class where oid='public.markets'::regclass")).rows[0].relrowsecurity,false);
 assert.equal((await db.query("select count(*)::int n from pg_policy where polrelid='public.markets'::regclass")).rows[0].n,2);
 for(const role of ['anon','authenticated'])assert.equal((await db.query("select has_table_privilege($1,'public.markets','UPDATE') ok",[role])).rows[0].ok,true);
 console.log('PASS no market ACL/policy/body changes and exact existing callers preserved');
 await db.exec(rollback);
 for(const f of snapshot.legacy){
  const acl=(await db.query("select jsonb_agg(jsonb_build_object('grantee',case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,'grantor',pg_get_userbyid(a.grantor),'grantable',a.is_grantable,'privilege',a.privilege_type)) acl from pg_proc p cross join lateral aclexplode(p.proacl) a where p.oid=to_regprocedure($1)",[f.signature])).rows[0].acl;
  assert.deepEqual(acl.sort((a,b)=>a.grantee.localeCompare(b.grantee)),[...f.acl].sort((a,b)=>a.grantee.localeCompare(b.grantee)));
 }
 console.log('PASS guarded rollback restores exact reviewed ACLs/grantors/options');
 await db.exec(isolate);await db.exec(install);
 for(const name of ['20261107_referral_activity_details.sql','20261108_referral_commission_presentation.sql','20261127_referral_program_discovery.sql'])await db.exec(read('app/supabase/migrations/'+name));
 await db.exec(read('release-1/16_prod_financial_login_reviewed.sql'));
 await db.exec(read('release-r6/sql/02_R6_postflight_read_only.sql'));
 await db.exec(read('release-1/17_financial_postflight_read_only.sql'));
 await db.exec(read('release-1/00_referral_role_postflight.sql'));
 assert.equal((await db.query("select to_regclass('public.contest_verified_receipts') t,to_regprocedure('public.contest_submit_verified(jsonb)') f")).rows[0].t,null);
 assert.equal((await db.query("select bool_and(not commissions_enabled) closed from public.referral_financial_settings")).rows[0].closed,true);
 await assert.rejects(db.exec(rollback),/financial roles exist/);await db.exec('rollback');
 console.log('PASS complete isolated Referral install + eight invokers + NOLOGIN, no contest bridge, no activation; unsafe rollback refused after role creation');
}finally{await db.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
