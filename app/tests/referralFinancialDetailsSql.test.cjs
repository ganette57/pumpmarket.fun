'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {PGlite}=require(process.argv[2]);const root=path.resolve(__dirname,'../supabase');
(async()=>{const db=new PGlite();try{
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit; alter default privileges in schema public grant all on tables to anon,authenticated,service_role; alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;');
  const names=[...require('../../production-profile.cjs').files];
  names.splice(names.indexOf('20261103_referral_reporting_admin.sql'),0,'20261101_referral_localhost_dev.sql','20261102_referral_devnet_manual_buy.sql');
  for(const name of names){let source=fs.readFileSync(path.join(root,'migrations',name),'utf8').replace(/approved_project text\s*:=\s*null/g,"approved_project text := 'gvdgsulnogkmtdbwftcs'");await db.exec(source);}
  if(!names.includes('20261107_referral_activity_details.sql'))await db.exec(fs.readFileSync(path.join(root,'migrations/20261107_referral_activity_details.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.join(root,'tests/20261107_referral_activity_details_test.sql'),'utf8'));
  assert.equal((await db.query('select count(*)::int n from public.referral_real_activity_details')).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from public.referral_real_activity')).rows[0].n,0);
  await db.exec(fs.readFileSync(path.join(root,'reviews/20261107_referral_activity_details_postflight.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.join(root,'reviews/20261107_referral_activity_details_rollback.sql'),'utf8'));
  assert.equal((await db.query("select to_regclass('public.referral_real_activity_details') missing")).rows[0].missing,null);
  assert.equal((await db.query("select has_function_privilege('referral_attribution_verifier','public.referral_attribution_command(text,jsonb)','EXECUTE') allowed")).rows[0].allowed,true);
  await db.exec(fs.readFileSync(path.join(root,'migrations/20261107_referral_activity_details.sql'),'utf8'));
  // Local-only persistent fixture to prove the recovery script refuses to erase evidence.
  await db.exec(fs.readFileSync(path.join(root,'tests/20261107_referral_activity_details_test.sql'),'utf8').replace(/rollback;\s*$/i,'commit;'));
  await assert.rejects(db.exec(fs.readFileSync(path.join(root,'reviews/20261107_referral_activity_details_rollback.sql'),'utf8')),/retain verified evidence/);
  await db.exec('rollback');assert.equal((await db.query('select count(*)::int n from public.referral_real_activity_details')).rows[0].n,2);
  console.log('PASS R5.1 PostgreSQL: exact BUY/SELL amounts, enrichment/replay, fees/genesis rejection, A/B isolation, scoped admin details, privileges, immutable evidence, disabled commissions/payments, full fixture rollback');
}finally{await db.close();}
const mainnet=new PGlite();try {
  await mainnet.exec('create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit');
  await mainnet.exec(fs.readFileSync(path.join(root,'production/01_referral_mainnet_install.sql'),'utf8').replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'"));
  await mainnet.exec(fs.readFileSync(path.join(root,'migrations/20261107_referral_activity_details.sql'),'utf8'));
  await mainnet.exec(fs.readFileSync(path.join(root,'tests/20261107_referral_activity_details_test.sql'),'utf8').replaceAll('devnet','mainnet-beta').replaceAll('A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ','DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ'));
  await mainnet.exec(fs.readFileSync(path.join(root,'production/02_referral_postflight_read_only.sql'),'utf8'));
  await mainnet.exec(fs.readFileSync(path.join(root,'reviews/20261107_referral_activity_details_postflight.sql'),'utf8'));
  console.log('PASS local MAINNET profile + additive R5.1: no DEV seed, scoped reports, fixtures fully rolled back, commissions/payments disabled');
}finally{await mainnet.close();}})().catch(e=>{console.error(e.message);process.exitCode=1});
