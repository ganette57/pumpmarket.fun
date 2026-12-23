'use strict';
// Isolated in-memory PostgreSQL only. No DSN or environment credentials accepted.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const engine = process.argv[2];
if (!engine || !path.isAbsolute(engine) || !engine.endsWith('/dist/index.cjs')) throw Error('Local PGlite module required');
const { PGlite } = require(engine);
const root = path.resolve(__dirname, '../supabase');
(async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create role authenticator noinherit;
      alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
      alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;`);
    for (const name of ['20261015_referral_financial_foundation.sql', '20261017_referral_payout_audit_append_only.sql',
      '20261017_referral_indexer_foundation.sql', '20261018_referral_identity_attribution.sql',
      '20261031_referral_user_journey.sql', '20261103_referral_reporting_admin.sql', '20261104_referral_admin_wallet_authorization.sql',
      '20261104_referral_payout_execution.sql']) {
      let sql = fs.readFileSync(path.join(root, 'migrations', name), 'utf8');
      // Local-fixture authorization only. Never rewrite a hosted migration.
      if (name === '20261103_referral_reporting_admin.sql') sql = sql.replace('approved_project text:=null', "approved_project text:='gvdgsulnogkmtdbwftcs'");
      await db.exec(sql);
    }
    const command = (nonce, action = 'overview') => `select public.referral_financial_wallet_admin_command(
      '${action}','{"cluster":"devnet"}','wallet:${'A'.repeat(32)}','${nonce}',extract(epoch from clock_timestamp())::bigint+120)`;
    await db.exec(command('a'.repeat(64)));
    await assert.rejects(db.exec(command('a'.repeat(64))), /duplicate key/);
    await assert.rejects(db.exec(command('b'.repeat(64), 'not-allowed')), /unsupported financial admin action/);
    assert.equal((await db.query('select count(*)::int n from public.referral_admin_command_nonces')).rows[0].n, 1);
    for (const role of ['anon', 'authenticated', 'referral_attribution_verifier']) {
      const result = await db.query(`select has_function_privilege('${role}',
        'public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint)','EXECUTE') allowed,
        has_table_privilege('${role}','public.referral_admin_command_nonces','SELECT,INSERT,UPDATE,DELETE') direct`);
      assert.equal(result.rows[0].allowed, false); assert.equal(result.rows[0].direct, false);
    }
    assert.equal((await db.query("select bool_and(not commissions_enabled) disabled from public.referral_financial_settings")).rows[0].disabled, true);
    console.log('PASS wallet-admin migration compiles, nonce is single-use, failures roll back nonce, least privileges and disabled commissions preserved');
    assert.equal((await db.query('select bool_and(not enabled) disabled from public.referral_payout_execution_settings')).rows[0].disabled,true);
    await db.exec(`insert into public.referral_payout_batches(id,cluster,period_start,period_end,scheduled_payout_date,
      status,total_lamports,payout_count,minimum_payout_lamports,created_by,approved_by,approved_at)
      values('00000000-0000-4000-8000-000000000001','devnet','2026-10-26','2026-11-02','2026-11-02',
      'approved',20000000,2,10000000,'wallet:fixture','wallet:fixture',now());
      insert into public.referral_payouts(id,batch_id,referrer_wallet,amount_lamports,status) values
      ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','${'B'.repeat(32)}',10000000,'approved'),
      ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','${'C'.repeat(32)}',10000000,'approved');`);
    const plan = { payoutId:'00000000-0000-4000-8000-000000000002',cluster:'devnet',source:'A'.repeat(32),recipient:'B'.repeat(32),
      amountLamports:'10000000',signature:'fixture-sig-one',signedTransaction:'fixture-signed-bytes',blockhash:'fixture-blockhash',
      lastValidBlockHeight:'100',balanceSlot:'80',balanceLamports:'10005000',feeLamports:'5000' };
    const claim = input => db.query('select public.referral_claim_payout_execution($1::jsonb) result',[JSON.stringify(input)]);
    await assert.rejects(claim(plan),/disabled/);
    await db.exec(`update public.referral_payout_execution_settings set enabled=true,treasury_wallet='${'A'.repeat(32)}' where cluster='devnet'`);
    await assert.rejects(claim({...plan,recipient:'D'.repeat(32)}),/plan mismatch/);
    assert.equal((await claim(plan)).rows[0].result.status,'processing');
    assert.equal((await claim(plan)).rows[0].result.status,'processing');
    await assert.rejects(claim({...plan,signature:'replacement'}),/cannot be replaced/);
    await assert.rejects(claim({...plan,payoutId:'00000000-0000-4000-8000-000000000003',recipient:'C'.repeat(32),signature:'fixture-sig-two'}),/insufficient unreserved/);
    assert.equal((await db.query('select count(*)::int n from public.referral_payout_execution_intents')).rows[0].n,1);
    const receipt = { payoutId:plan.payoutId,cluster:'devnet',signature:plan.signature,amountLamports:'10000000',
      feeLamports:'5000',slot:'80',finalizedAt:'2026-11-04T12:00:00Z' };
    await db.query('select public.referral_record_finalized_payout($1::jsonb)',[JSON.stringify(receipt)]);
    await db.query('select public.referral_record_finalized_payout($1::jsonb)',[JSON.stringify(receipt)]);
    assert.equal((await db.query('select status from public.referral_payouts where id=$1',[plan.payoutId])).rows[0].status,'confirmed');
    for(const role of ['anon','authenticated','referral_attribution_verifier']) {
      const r=await db.query(`select has_function_privilege('${role}','public.referral_claim_payout_execution(jsonb)','EXECUTE') allowed,
        has_table_privilege('${role}','public.referral_payout_execution_intents','SELECT,INSERT,UPDATE,DELETE') direct`);
      assert.equal(r.rows[0].allowed,false);assert.equal(r.rows[0].direct,false);
    }
    console.log('PASS payout SQL: default closed, approved plan, funding reservation, one immutable signature, duplicate claim/confirmation, no direct untrusted access');
    const preflight=await db.exec(fs.readFileSync(path.join(root,'production/00_referral_preflight_read_only.sql'),'utf8'));
    assert.ok(preflight.some(result=>result.rows?.[0]?.referral_production_preflight));
    console.log('PASS PROD catalog preflight syntax in local PostgreSQL; READ ONLY/ROLLBACK, no hosted access');
  } finally { await db.close(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
