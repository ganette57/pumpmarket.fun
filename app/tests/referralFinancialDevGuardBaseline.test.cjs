'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const engine=process.argv[2];if(!engine||!path.isAbsolute(engine)||!engine.endsWith('/dist/index.cjs'))throw Error('Local PostgreSQL engine required');
const {PGlite}=require(engine),root=path.resolve(__dirname,'../supabase');
const original=fs.readFileSync(path.join(root,'migrations/20261102_referral_devnet_manual_buy.sql'),'utf8');
const reviewed=fs.readFileSync(path.join(__dirname,'fixtures/referral-dev-guards-reviewed.sql'),'utf8');
const approved={referral_localhost_activation_guard:'ba46e95d66a0358b97561ea2021dd044fb35ace497859c944774c1210c796a92',
  referral_devnet_manual_commission_guard:'b0c3296a7cb4ad1da553842d131f2526e63096e0248821197dae49c7601de594'};
function body(source,name){const re=new RegExp('function public\\.'+name+'\\(\\)[\\s\\S]*?as \\$guard\\$([\\s\\S]*?)\\$guard\\$;');
  const match=source.match(re);assert.ok(match,'missing body');return match[1];}
// Comparison for these two reviewed, comment-free bodies ONLY. String literals
// remain atomic and byte-exact; token boundaries and operators are not erased.
function tokens(source){assert.equal(/--|\/\*/.test(source),false);return source.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|[A-Za-z_][A-Za-z_0-9$]*|\d+|<>|<=|>=|!=|:=|::|\|\||[^\s]/g);}
for(const name of Object.keys(approved)){
  const live=body(reviewed,name),base=body(original,name);
  assert.equal(crypto.createHash('sha256').update(live).digest('hex'),approved[name],'fixture must match actual DEV evidence');
  assert.notEqual(live,base);assert.deepEqual(tokens(live),tokens(base),`SQL token change in ${name}`);
}
console.log('PASS: both actual DEV hashes reproduced; SQL tokens and string literals exactly match the compact reviewed baseline');
(async()=>{const db=new PGlite();try{
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit');
  const files=require('../../production-profile.cjs').files;
  const bootstrap=files.slice(0,files.indexOf('20261104_referral_admin_wallet_authorization.sql'));
  bootstrap.splice(bootstrap.indexOf('20261103_referral_reporting_admin.sql'),0,
    '20261101_referral_localhost_dev.sql','20261102_referral_devnet_manual_buy.sql');
  for(const name of bootstrap){const sql=fs.readFileSync(path.join(root,'migrations',name),'utf8')
    .replace(/approved_project text\s*:=\s*null/g,"approved_project text := 'gvdgsulnogkmtdbwftcs'");await db.exec(sql);}
  await db.exec(reviewed);
  const actual=(await db.query(`select proname,encode(sha256(convert_to(prosrc,'UTF8')),'hex') hash from pg_proc
    where oid in('public.referral_localhost_activation_guard()'::regprocedure,'public.referral_devnet_manual_commission_guard()'::regprocedure)`)).rows;
  for(const f of actual)assert.equal(f.hash,approved[f.proname]);
  await db.exec(fs.readFileSync(path.join(root,'dev/referral_guard_definitions_read_only.sql'),'utf8'));
  // Existing A/B, immutable ownership/relationship, historical commission/audit.
  await db.exec(`insert into public.referral_financial_origins(environment,origin) values('guard-test','https://guard-test.invalid');
    update public.referral_attribution_clusters set expected_genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' where cluster='devnet';
    select public.referral_attribution_command('enroll',jsonb_build_object('did','did:privy:guard-A','wallet',repeat('E',32),
      'code',repeat('c',32),'environment','guard-test','origin','https://guard-test.invalid'));
    select public.referral_attribution_command('capture',jsonb_build_object('code',repeat('c',32),'token_hash',repeat('8',64),
      'environment','guard-test','origin','https://guard-test.invalid'));
    select public.referral_attribution_command('enroll',jsonb_build_object('did','did:privy:guard-B','wallet',repeat('F',32),
      'code',repeat('d',32),'capture_hash',repeat('8',64),'environment','guard-test','origin','https://guard-test.invalid'));
    select public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did','did:privy:guard-B','wallet',repeat('F',32),
      'cluster','devnet','environment','guard-test','origin','https://guard-test.invalid'));
    select public.referral_attribution_command('observe_head',jsonb_build_object('did','did:privy:guard-B',
      'id',(select id from public.referral_wallet_eligibility where wallet=repeat('F',32)),'head','200',
      'genesis','EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG','environment','guard-test','origin','https://guard-test.invalid'));
    select public.referral_attribution_command('open_eligibility',jsonb_build_object('did','did:privy:guard-B',
      'id',(select id from public.referral_wallet_eligibility where wallet=repeat('F',32)),'finalized_slot','210',
      'genesis','EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG','environment','guard-test','origin','https://guard-test.invalid'));
    insert into public.referral_devnet_manual_gate(genesis,starts_at,start_slot,expires_at,buyer_wallet,referrer_wallet,signature)
      values('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',clock_timestamp()-interval '2 seconds',210,
        clock_timestamp()+interval '1 minute',repeat('F',32),repeat('E',32),repeat('2',88));
    update public.referral_financial_settings set commissions_enabled=true,
      activation_at=(select starts_at from public.referral_devnet_manual_gate),activation_slot=210 where cluster='devnet';
    select public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      repeat('2',88),0,'platform',repeat('E',32),repeat('F',32),'existing-market',repeat('G',32),true,1000000,211,clock_timestamp());
    update public.referral_financial_settings set commissions_enabled=false where cluster='devnet';
    update public.referral_devnet_manual_gate set expires_at=clock_timestamp();`);
  async function snapshot(){return (await db.query(`select jsonb_build_object(
    'settings',(select jsonb_agg(to_jsonb(t) order by cluster) from public.referral_financial_settings t),
    'identities',(select jsonb_agg(to_jsonb(t) order by did) from public.referral_financial_identities t),
    'wallets',(select jsonb_agg(to_jsonb(t) order by wallet) from public.referral_financial_wallets t),
    'proofs',(select jsonb_agg(to_jsonb(t) order by id) from public.referral_wallet_proofs t),
    'eligibility',(select jsonb_agg(to_jsonb(t) order by id) from public.referral_wallet_eligibility t),
    'relations',(select jsonb_agg(to_jsonb(t) order by referred_did) from public.referral_financial_relationships t),
    'commissions',(select jsonb_agg(to_jsonb(t) order by id) from public.referral_commissions t),
    'audit',(select jsonb_agg(to_jsonb(t) order by id) from public.referral_attribution_audit t),
    'payoutAudit',(select jsonb_agg(to_jsonb(t) order by id) from public.referral_payout_audit t)) result`)).rows[0].result;}
  const before=await snapshot();
  const installer=fs.readFileSync(path.join(root,'dev/20261106_referral_r4_r5_install.dev-ready.sql'),'utf8');
  let old=installer.replace(/do \$reviewed_guard_preflight\$[\s\S]*?end \$reviewed_guard_preflight\$;/,'');
  for(const [live,compact] of [[approved.referral_localhost_activation_guard,'9681b782f1ed7291f72c5162f4e3864cd97aa254c96a32df885082257c5ee951'],
    [approved.referral_devnet_manual_commission_guard,'3ea8c9d077abb3d6d843729ec5b9f549403f8166da7ecfdc747879451e25ae5a']])old=old.replaceAll(live,compact);
  await assert.rejects(db.exec(old),/activation guard baseline differs/);await db.exec('rollback');
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query("select to_regclass('public.referral_admin_command_nonces') missing")).rows[0].missing,null);
  assert.equal((await db.query("select to_regprocedure('public.referral_attribution_command_r4_base(text,jsonb)') missing")).rows[0].missing,null);
  console.log('PASS: original raw-hash failure reproduced on actual DEV formatting; complete R4/R5 rollback preserves existing A/B and ledger');
  for(const mutation of [reviewed.replace('clock_timestamp()>=gate.expires_at','clock_timestamp()>gate.expires_at'),
    reviewed.replace('or not new.is_buy','or false')]){
    await db.exec(mutation);await assert.rejects(db.exec(installer),/baseline differs/);await db.exec('rollback');
    assert.deepEqual(await snapshot(),before);await db.exec(reviewed);
  }
  await db.exec('alter table public.referral_commissions disable trigger referral_devnet_manual_commission_guard');
  await assert.rejects(db.exec(installer),/baseline differs/);await db.exec('rollback');
  await db.exec('alter table public.referral_commissions enable trigger referral_devnet_manual_commission_guard');
  console.log('PASS: changed expiry or BUY restriction and disabled trigger rejected before DDL; no normalization bypass');
  await db.exec(installer);assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query('select count(*)::int n from public.referral_devnet_automatic_gate')).rows[0].n,0);
  assert.equal((await db.query('select bool_and(not enabled and treasury_wallet is null) closed from public.referral_payout_execution_settings')).rows[0].closed,true);
  await assert.rejects(db.exec("update public.referral_financial_settings set commissions_enabled=true where cluster='devnet'"),/valid owner-approved DEVNET manual gate/);
  await assert.rejects(db.exec("update public.referral_financial_settings set commissions_enabled=true where cluster='mainnet-beta'"),/forbids mainnet/);
  assert.deepEqual(await snapshot(),before);
  console.log('PASS: corrected full installer succeeds with both actual DEV functions; existing rows byte-equivalent; commissions/payouts closed and treasury NULL');
  let open=fs.readFileSync(path.join(root,'tests/referral_devnet_open_automatic_window.sql'),'utf8')
    .replace('observed_genesis text := null',"observed_genesis text := 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'")
    .replace('observed_slot bigint := null','observed_slot bigint := 300')
    .replace('observed_at timestamptz := null',"observed_at timestamptz := clock_timestamp()-interval '1 second'");
  await db.exec(open);
  for(const [signature,isBuy] of [['reviewed-buy',true],['reviewed-sell',false]]){
    await db.query(`select public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      $1,0,'platform',repeat('E',32),repeat('F',32),'new-market',repeat('G',32),$2,1000000,301,clock_timestamp())`,[signature,isBuy]);
  }
  assert.equal((await db.query("select sum(commission_lamports)::text amount from public.referral_commissions where trade_signature in ('reviewed-buy','reviewed-sell')")).rows[0].amount,'600000');
  await db.exec(fs.readFileSync(path.join(root,'tests/referral_devnet_close_automatic_window.sql'),'utf8'));
  assert.equal((await db.query('select bool_and(not commissions_enabled) closed from public.referral_financial_settings')).rows[0].closed,true);
  assert.equal((await db.query('select count(*)::int n from public.referral_payout_execution_intents')).rows[0].n,0);
  console.log('PASS: both formatted guards retain manual/mainnet refusals; explicitly approved local window allows exact BUY/SELL accounting and closes with zero payouts');
}finally{await db.close();}})().catch(e=>{console.error('FAIL reviewed DEV guard regression:',e.message);process.exitCode=1;});
