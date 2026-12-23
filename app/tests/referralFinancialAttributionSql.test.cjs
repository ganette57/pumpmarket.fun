// Optional disposable PostgreSQL execution. No hosted connection or filesystem database is used.
// Install @electric-sql/pglite in a temporary directory and expose it through NODE_PATH.
const { PGlite } = require('@electric-sql/pglite');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'../supabase');
(async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create role authenticator noinherit;
      grant usage on schema public to anon,authenticated,service_role;
      alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
      alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;`);
    for (const file of [
      'migrations/20261015_referral_financial_foundation.sql',
      'migrations/20261017_referral_payout_audit_append_only.sql',
      'tests/20261015_referral_financial_foundation_test.sql',
      'migrations/20261017_referral_indexer_foundation.sql',
      'tests/20261017_referral_indexer_foundation_test.sql',
      'migrations/20261018_referral_identity_attribution.sql',
      'tests/20261018_referral_identity_attribution_test.sql',
    ]) {
      await db.exec(fs.readFileSync(path.join(root,file),'utf8'));
      console.log(`PASS: ${file}`);
    }
    const rows = (await db.query(`select (select count(*) from public.referral_financial_identities)::text identities,
      (select count(*) from public.referral_commissions)::text commissions,
      (select bool_and(not commissions_enabled) from public.referral_financial_settings) disabled`)).rows;
    require('node:assert/strict').deepEqual(rows,[{identities:'0',commissions:'0',disabled:true}]);
    console.log('PASS: broad default grants revoked; rollback leaves zero fixtures and commissions disabled');
  } finally { await db.close(); }
  // Installation must reject inherited capabilities and unrelated PUBLIC
  // SECURITY DEFINER RPCs, without changing any legacy permissions.
  for (const fault of ['public-rpc','parent-membership']) {
    const isolated = new PGlite();
    try {
      await isolated.exec(`create role anon; create role authenticated; create role service_role bypassrls;
        create role authenticator noinherit;`);
      for (const file of ['20261015_referral_financial_foundation.sql','20261017_referral_payout_audit_append_only.sql','20261017_referral_indexer_foundation.sql']) {
        await isolated.exec(fs.readFileSync(path.join(root,'migrations',file),'utf8'));
      }
      if (fault === 'public-rpc') await isolated.exec(`create function public.unrelated_privileged_fixture() returns integer
        language sql security definer as 'select 1';`);
      else await isolated.exec(`create role referral_attribution_verifier noinherit nologin;
        grant anon to referral_attribution_verifier;`);
      await require('node:assert/strict').rejects(isolated.exec(fs.readFileSync(path.join(root,'migrations/20261018_referral_identity_attribution.sql'),'utf8')),
        fault === 'public-rpc' ? /unrelated SECURITY DEFINER RPC/ : /unexpected parent memberships/);
      await isolated.exec('rollback;');
      require('node:assert/strict').equal((await isolated.query("select to_regclass('public.referral_financial_identities') as table_name")).rows[0].table_name,null);
      if (fault === 'public-rpc') require('node:assert/strict').equal((await isolated.query(
        "select has_function_privilege('anon','public.unrelated_privileged_fixture()','EXECUTE') as preserved")).rows[0].preserved,true);
      console.log(`PASS: verifier boundary rejects ${fault} atomically without changing unrelated ACLs`);
    } finally {await isolated.close();}
  }
})().catch((error) => { console.error(error.message,error.where || ''); process.exitCode=1; });
