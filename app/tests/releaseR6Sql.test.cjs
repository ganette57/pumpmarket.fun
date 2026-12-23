'use strict';
// Disposable local PostgreSQL only; never reads credentials or hosted URLs.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {PGlite}=require(process.argv[2]),root=path.resolve(__dirname,'../supabase');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const approved=read('production/01_referral_mainnet_install.sql').replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'");
const roles='create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit';
(async()=>{const db=new PGlite();try{
  await db.exec(roles);
  await db.exec(read('production/00_referral_preflight_read_only.sql'));
  await db.exec(approved);
  await db.exec(read('migrations/20261107_referral_activity_details.sql'));
  await db.exec(read('migrations/20261108_referral_commission_presentation.sql'));
  const results=await db.exec(read('production/00_referral_preflight_read_only.sql'));
  const state=results.flatMap(r=>r.rows||[]).find(r=>r.referral_production_preflight).referral_production_preflight;
  assert.equal(state.reportingVersions.r51,true);assert.equal(state.reportingVersions.r52,true);
  assert.ok(state.existingFinancialRelations.includes('referral_real_activity_details'));
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../release-r6/sql/02_R6_postflight_read_only.sql'),'utf8'));
  assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,0);
  await assert.rejects(db.exec(approved),/fresh financial schema/);await db.exec('rollback');
  console.log('PASS R6 fresh PROD installation order, R51/R52 catalog detection, combined READ ONLY postflight, no ledger changes, disabled commissions/payments, rerun rejected');
}finally{await db.close();}
const legacy=new PGlite();try {
  await legacy.exec(roles);
  await legacy.exec('create function public.unreviewed_privileged_rpc() returns int language sql security definer as $$ select 1 $$');
  await assert.rejects(legacy.exec(approved),/privileged|SECURITY DEFINER|verifier|unrelated/i);await legacy.exec('rollback');
  assert.equal((await legacy.query("select to_regclass('public.referral_financial_settings') missing")).rows[0].missing,null);
  assert.equal((await legacy.query("select has_function_privilege('anon','public.unreviewed_privileged_rpc()','EXECUTE') allowed")).rows[0].allowed,true);
  console.log('PASS R6 unreviewed legacy PUBLIC definer blocks installation atomically; existing legacy permissions are not modified');
}finally{await legacy.close();}})().catch(e=>{console.error(e.message);process.exitCode=1;});
