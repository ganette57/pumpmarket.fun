'use strict';
// LOCAL disposable PostgreSQL only. All signatures, wallets and claims below are
// synthetic fixtures. This is NOT the real on-chain financial acceptance test.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {PGlite}=require(process.argv[2]),root=path.resolve(__dirname,'../supabase');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const approve=sql=>sql.replace(/approved_project text\s*:=\s*null/g,"approved_project text := 'gvdgsulnogkmtdbwftcs'");
const migration='migrations/20261108_referral_commission_presentation.sql';
const genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',program='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ';
(async()=>{const db=new PGlite();try {
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit;alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;');
  const names=[...require('../../production-profile.cjs').files];
  names.splice(names.indexOf('20261103_referral_reporting_admin.sql'),0,'20261101_referral_localhost_dev.sql','20261102_referral_devnet_manual_buy.sql');
  for(const name of names)await db.exec(approve(read('migrations/'+name)));
  await db.exec(read('migrations/20261106_referral_devnet_automatic_gate.sql'));
  await db.exec(read('migrations/20261107_referral_activity_details.sql'));
  await db.exec(read(migration));
  await db.exec(read('tests/20261108_referral_commission_presentation_test.sql'));
  assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,0);
  await db.exec(read('reviews/20261108_referral_commission_presentation_postflight.sql'));
  await db.exec(read('reviews/20261108_referral_commission_presentation_rollback.sql'));
  await db.exec(read(migration));
  // Seed A/B locally, using the existing secure enrollment/eligibility APIs.
  await db.exec(read('tests/20261107_referral_activity_details_test.sql').replaceAll('details-test-genesis',genesis).replace(/rollback;\s*$/i,'commit;'));
  const open=read('tests/referral_devnet_open_automatic_window.sql').replace('observed_genesis text := null',`observed_genesis text := '${genesis}'`)
    .replace('observed_slot bigint := null','observed_slot bigint := 300').replace('observed_at timestamptz := null',"observed_at timestamptz := clock_timestamp()-interval '1 second'");
  await db.exec(open);
  const creator=(await db.query("select official_creator_wallets[1] creator from public.referral_financial_settings where cluster='devnet'")).rows[0].creator;
  const stamp=new Date().toISOString();
  const insert=(sig,source,fee,slot=301,wallet='E'.repeat(32))=>db.query(`select public.referral_insert_verified_commission('devnet',$1,$2,0,$3,$4,$5,'r52-market',$6,true,$7,$8,$9) id`,[program,sig,source,'D'.repeat(32),wallet,creator,fee,slot,stamp]);
  const id=(await insert('r52-new-buy','platform','1000000')).rows[0].id;
  assert.equal((await insert('r52-new-buy','platform','1000000')).rows[0].id,id);
  assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,1);
  for(const args of [['r52-retro','platform','1000000',299],['r52-other','platform','1000000',301,'F'.repeat(32)]])await assert.rejects(insert(...args));
  await db.query('select public.referral_record_real_activity($1::jsonb)',[JSON.stringify({cluster:'devnet',programId:program,signature:'r52-new-buy',eventIndex:0,wallet:'E'.repeat(32),market:'r52-market',isBuy:true,slot:'301',finalizedAt:stamp,genesis,
    grossLamports:'100000099',platformFeeLamports:'1000000',creatorFeeLamports:'2000001',marketName:'Synthetic local financial test'})]);
  const report=()=>db.query("select public.referral_activity_item(id) item from public.referral_real_activity where signature='r52-new-buy'");
  let item=(await report()).rows[0].item;assert.equal(item.recordedCommissionLamports,'300000');assert.equal(item.estimatedCommissionLamports,'300000');assert.deepEqual(item.commissionStatuses,['available']);
  await insert('r52-new-buy','official_creator','2000001');
  item=(await report()).rows[0].item;assert.equal(item.recordedCommissionLamports,'900000');assert.equal(item.estimatedCommissionLamports,'300000');assert.equal(item.verifiedCreatorFeeLamports,'0');
  await db.query('select public.referral_settle_official_creator_commissions($1,$2,$3,$4,$5,$6)',['devnet',program,'r52-market','synthetic-claim-not-onchain','2000001',stamp]);
  item=(await report()).rows[0].item;assert.equal(item.estimatedCommissionLamports,'900000');assert.equal(item.verifiedCreatorFeeLamports,'2000001');
  const checks=await db.exec(read('tests/referral_r52_verify_devnet_commission_read_only.sql'));
  const diagnostic=checks.flatMap(result=>result.rows||[]).find(row=>row.devnet_result)?.devnet_result;
  assert.equal(diagnostic.exact30PercentLamports,true);assert.equal(diagnostic.exactlyOneNewPlatformCommission,true);
  assert.equal(diagnostic.attributedPair,true);assert.equal(diagnostic.verifiedActivityMatchesFee,true);
  assert.equal(diagnostic.paymentsClosedAndTreasuryEmpty,true);assert.equal(diagnostic.noPayoutSinceOpening,true);
  await db.exec("update public.referral_devnet_automatic_gate set expires_at=starts_at+interval '1 microsecond'");
  await assert.rejects(insert('r52-expired','platform','1000000'));
  await db.exec(read('tests/referral_devnet_close_automatic_window.sql'));
  await assert.rejects(insert('r52-closed','platform','1000000'));
  assert.equal((await db.query('select bool_and(not commissions_enabled) closed from public.referral_financial_settings')).rows[0].closed,true);
  assert.equal((await db.query('select count(*)::int n from public.referral_payout_execution_intents')).rows[0].n,0);
  await db.exec(read('reviews/20261108_referral_commission_presentation_rollback.sql'));
  assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,2);
  console.log('PASS LOCAL SQL R5.2: estimate/ledger separation, unknown amount, exact 30%, pending creator excluded until synthetic settlement, pair-only fresh BUY, replay UUID, retroactive/foreign-wallet/expired/closed rejection, no payouts, recovery preserves ledger');
}finally{await db.close();}
const mainnet=new PGlite();try {
  await mainnet.exec('create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit');
  await mainnet.exec(read('production/01_referral_mainnet_install.sql').replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'"));
  await mainnet.exec(read('migrations/20261107_referral_activity_details.sql'));await mainnet.exec(read(migration));
  await mainnet.exec(read('tests/20261108_referral_commission_presentation_test.sql').replaceAll('devnet','mainnet-beta').replaceAll(program,'DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ'));
  await mainnet.exec(read('reviews/20261108_referral_commission_presentation_postflight.sql'));
  console.log('PASS LOCAL mainnet install order: base -> R5.1 -> R5.2, reporting isolated and financial activation/payouts disabled');
}finally{await mainnet.close();}})().catch(e=>{console.error(e.message);process.exitCode=1});
