'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const engine=process.argv[2];if(!engine||!path.isAbsolute(engine)||!engine.endsWith('/dist/index.cjs'))throw Error('Local PostgreSQL engine path required');
const {PGlite}=require(engine),root=path.resolve(__dirname,'../supabase');
(async()=>{const db=new PGlite();try{
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit');
  let bundle=fs.readFileSync(path.join(root,'production/01_referral_mainnet_install.sql'),'utf8');
  await db.exec(bundle.replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'"));
  const fixture=fs.readFileSync(path.join(root,'tests/20261106_referral_real_activity_test.sql'),'utf8')
    .replaceAll('devnet','mainnet-beta').replaceAll('A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ','DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ');
  await db.exec(fixture);
  assert.equal((await db.query('select count(*)::int n from public.referral_real_activity')).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from public.referral_activity_jobs')).rows[0].n,0);
  console.log('PASS activity SQL: verified BUY/SELL independent of commission activation, unique trader/replay, identity isolation, genesis/boundaries/revocation, grants, full rollback and zero payouts');
}finally{await db.close();}
const dev=new PGlite();try{
  await dev.exec('create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit');
  const files=[...require('../../production-profile.cjs').files];
  files.splice(files.indexOf('20261103_referral_reporting_admin.sql'),0,'20261101_referral_localhost_dev.sql','20261102_referral_devnet_manual_buy.sql');
  const combined=process.argv.includes('--from-c2');
  const beforeR4=files.slice(0,files.indexOf('20261104_referral_admin_wallet_authorization.sql'));
  for(const name of (combined?beforeR4:files.filter(name=>name!=='20261106_referral_real_activity.sql'))){let sql=fs.readFileSync(path.join(root,'migrations',name),'utf8');
    sql=sql.replace(/approved_project text\s*:=\s*null/g,"approved_project text := 'gvdgsulnogkmtdbwftcs'");await dev.exec(sql);}
  const installer=fs.readFileSync(path.join(root,combined?'dev/20261106_referral_r4_r5_install.dev-ready.sql':'dev/20261106_referral_r5_install.sql'),'utf8');
  const unapproved=combined?installer.replace("approved_project text := 'gvdgsulnogkmtdbwftcs'",'approved_project text := null'):installer;
  await assert.rejects(dev.exec(unapproved),/explicit DEV R5 installation|approved DEV project/);await dev.exec('rollback');
  assert.equal((await dev.query("select to_regclass('public.referral_real_activity') missing")).rows[0].missing,null);
  await dev.exec(installer.replace('approved_project text := null',"approved_project text := 'gvdgsulnogkmtdbwftcs'"));
  assert.equal((await dev.query('select count(*)::int n from public.referral_devnet_automatic_gate')).rows[0].n,0);
  let fixtures=fs.readFileSync(path.join(root,'tests/20261106_referral_real_activity_test.sql'),'utf8');
  fixtures=fixtures.slice(0,fixtures.indexOf("  perform public.referral_attribution_command('revoke_wallet'"))+"end $test$;\ncommit;";
  fixtures=fixtures.replaceAll('activity-test-genesis','EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
  await dev.exec(fixtures);
  const open=fs.readFileSync(path.join(root,'tests/referral_devnet_open_automatic_window.sql'),'utf8');
  await assert.rejects(dev.exec(open),/fresh finalized DEVNET/);await dev.exec('rollback');
  const ready=open.replace('observed_genesis text := null',"observed_genesis text := 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'")
    .replace('observed_slot bigint := null','observed_slot bigint := 300')
    .replace('observed_at timestamptz := null',"observed_at timestamptz := clock_timestamp()-interval '1 second'");
  await dev.exec(ready);
  const insert=`select public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'automatic-buy-test',0,'platform',repeat('A',32),repeat('B',32),'market',repeat('C',32),true,1000000,301,clock_timestamp())`;
  await dev.exec(insert);await dev.exec(insert.replace('clock_timestamp()',"(select trade_finalized_at from public.referral_commissions where trade_signature='automatic-buy-test')"));
  assert.equal((await dev.query("select commission_lamports::text amount from public.referral_commissions where trade_signature='automatic-buy-test'")).rows[0].amount,'300000');
  await dev.exec(insert.replaceAll('automatic-buy-test','automatic-sell-test').replace('true,1000000','false,1000000'));
  await assert.rejects(dev.exec(insert.replaceAll('automatic-buy-test','retroactive-test').replace('301,clock_timestamp()','299,clock_timestamp()')),/window|attribution|activation/);
  await dev.exec(fs.readFileSync(path.join(root,'tests/referral_devnet_close_automatic_window.sql'),'utf8'));
  await assert.rejects(dev.exec(insert.replaceAll('automatic-buy-test','closed-test')),/disabled/);
  assert.equal((await dev.query("select commissions_enabled from public.referral_financial_settings where cluster='mainnet-beta'")).rows[0].commissions_enabled,false);
  assert.equal((await dev.query('select count(*)::int n from public.referral_payout_execution_intents')).rows[0].n,0);
  console.log('PASS DEV automatic window: pinned manual baseline, default closed, resolver-selected A/B, fresh observation, real commission RPC BUY/SELL exact 30%, replay, retroactive refusal, close, mainnet and payouts disabled');
}finally{await dev.close();}})().catch(e=>{console.error(e.message);process.exitCode=1;});
