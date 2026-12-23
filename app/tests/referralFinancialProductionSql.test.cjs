'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const engine=process.argv[2];if(!engine||!path.isAbsolute(engine)||!engine.endsWith('/dist/index.cjs'))throw Error('Local PostgreSQL engine path required');
const {PGlite}=require(engine);const root=path.resolve(__dirname,'../supabase');
(async()=>{const db=new PGlite();try{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit;
    alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
    alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;`);
  const bundle=fs.readFileSync(path.join(root,'production/01_referral_mainnet_install.sql'),'utf8');
  assert.ok(!bundle.includes('gvdgsulnogkmtdbwftcs'));assert.ok(!bundle.includes('A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ'));
  await assert.rejects(db.exec(bundle),/explicit PROD project approval required/);await db.exec('rollback');
  assert.equal((await db.query("select to_regclass('public.referral_financial_settings') missing")).rows[0].missing,null);
  await db.exec(bundle.replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'"));
  const settings=(await db.query('select cluster,commissions_enabled,minimum_payout_lamports::text minimum from public.referral_financial_settings')).rows;
  assert.deepEqual(settings,[{cluster:'mainnet-beta',commissions_enabled:false,minimum:'10000000'}]);
  assert.equal((await db.query('select bool_and(not enabled) disabled from public.referral_payout_execution_settings')).rows[0].disabled,true);
  assert.equal((await db.query("select pg_has_role('authenticator','referral_attribution_verifier','MEMBER') allowed")).rows[0].allowed,false);
  assert.equal((await db.query("select count(*)::int n from public.referral_indexer_checkpoints where cluster='devnet'")).rows[0].n,0);
  for(const name of ['20261031_referral_user_journey_test.sql','20261103_referral_reporting_admin_test.sql']){
    const sql=fs.readFileSync(path.join(root,'tests',name),'utf8').replaceAll('mainnet-beta','WRONG_CLUSTER_SENTINEL').replaceAll('devnet','mainnet-beta')
      .replaceAll('WRONG_CLUSTER_SENTINEL','devnet').replaceAll('A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ','DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ');
    await db.exec(sql);
  }
  const nonce='a'.repeat(64);
  await db.query("select public.referral_financial_wallet_admin_command('overview',$1::jsonb,$2,$3,extract(epoch from clock_timestamp())::bigint+120)",
    [JSON.stringify({cluster:'mainnet-beta'}),'wallet:'+'A'.repeat(32),nonce]);
  assert.equal((await db.query("select count(*)::int n from public.referral_financial_identities")).rows[0].n,0);
  assert.equal((await db.query("select bool_and(not commissions_enabled) disabled from public.referral_financial_settings")).rows[0].disabled,true);
  await db.exec(fs.readFileSync(path.join(root,'production/02_referral_postflight_read_only.sql'),'utf8'));
  await db.exec(`update public.referral_payout_execution_settings set treasury_wallet='${'A'.repeat(32)}' where cluster='mainnet-beta';
    insert into public.referral_payout_batches(id,cluster,period_start,period_end,scheduled_payout_date,status,
      total_lamports,payout_count,minimum_payout_lamports,created_by,approved_by,approved_at)
      values('00000000-0000-4000-8000-000000000001','mainnet-beta','2026-10-26','2026-11-02','2026-11-02','approved',10000000,1,10000000,'fixture','wallet:fixture',now());
    insert into public.referral_payouts(id,batch_id,referrer_wallet,amount_lamports,status)
      values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','${'B'.repeat(32)}',10000000,'approved');`);
  const plan={payoutId:'00000000-0000-4000-8000-000000000002',cluster:'mainnet-beta',source:'A'.repeat(32),recipient:'B'.repeat(32),amountLamports:'10000000',
    unsignedTransaction:'fixture-unsigned-one',blockhash:'fixture-blockhash-one',lastValidBlockHeight:'100'};
  const pin=input=>db.query('select public.referral_pin_external_payout_package($1::jsonb) result',[JSON.stringify(input)]);
  assert.equal((await pin(plan)).rows[0].result.unsignedTransaction,plan.unsignedTransaction);
  assert.equal((await pin({...plan,unsignedTransaction:'replacement',blockhash:'replacement'})).rows[0].result.unsignedTransaction,plan.unsignedTransaction);
  await assert.rejects(db.query("select public.referral_cancel_payout_batch($1,'wallet:fixture','fixture rejection')",['00000000-0000-4000-8000-000000000001']),/manual reconciliation/);
  assert.equal((await db.query('select status from public.referral_payouts where id=$1',[plan.payoutId])).rows[0].status,'approved');
  await db.exec("update public.referral_payout_execution_settings set enabled=true where cluster='mainnet-beta'");
  await assert.rejects(db.query('select public.referral_claim_payout_execution($1::jsonb)',[JSON.stringify({...plan,
    blockhash:'unapproved',signature:'fixture-signature',signedTransaction:'fixture-signed',feeLamports:'5000',balanceSlot:'80',balanceLamports:'10005000'})]),/pinned external package/);
  await db.exec("update public.referral_payout_execution_settings set enabled=false where cluster='mainnet-beta'");
  const login=fs.readFileSync(path.join(root,'production/03_financial_login_guarded.sql'),'utf8');
  await assert.rejects(db.exec(login),/explicit PROD LOGIN approval/);await db.exec('rollback');
  await db.exec(login.replace('approved_project text:=null',"approved_project text:='lrzxrciozsujfpxbazmq'"));
  assert.equal((await db.query("select rolcanlogin from pg_roles where rolname='referral_financial_login_a'")).rows[0].rolcanlogin,false);
  await db.exec('revoke referral_attribution_verifier from referral_financial_login_a; drop role referral_financial_login_a; create function public.prod_invoker_fixture() returns integer language sql as $$select 1$$');
  const approvedLogin=login.replace('approved_project text:=null',"approved_project text:='lrzxrciozsujfpxbazmq'");
  await assert.rejects(db.exec(approvedLogin),/unapproved callable routine/);await db.exec('rollback');
  const fn=(await db.query(`select 'public.prod_invoker_fixture()' signature,'integer' return_type,'sql' language,
    encode(sha256(convert_to(pg_get_functiondef('public.prod_invoker_fixture()'::regprocedure),'UTF8')),'hex') sha256`)).rows[0];
  const bad=approvedLogin.replace("approved_functions jsonb:='[]'",`approved_functions jsonb:='${JSON.stringify([{...fn,sha256:'0'.repeat(64)}])}'`);
  await assert.rejects(db.exec(bad),/unapproved PROD routine definition/);await db.exec('rollback');
  await db.exec(approvedLogin.replace("approved_functions jsonb:='[]'",`approved_functions jsonb:='${JSON.stringify([fn])}'`));
  console.log('PASS mainnet install atomic/fail-closed, no DEV seeds/data, dedicated verifier without JWT membership, user/admin SQL fixtures, nonce, dormant commissions/payouts');
  console.log('PASS external message pinned before signing; alternate export reuses bytes; rejection cannot release externally signable funds; substituted execution rejected; guarded NOLOGIN creation');
}finally{await db.close();}})().catch(error=>{console.error(error.message);process.exitCode=1});
