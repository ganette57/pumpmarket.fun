// In-memory PostgreSQL only. No network, credentials or application database.
// NODE_PATH=<temporary node_modules containing @electric-sql/pglite> node <this file>
const { PGlite } = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../supabase');
const migrationTemplate = fs.readFileSync(path.join(root, 'migrations/20261018_legacy_rpc_execute_hardening.sql'), 'utf8');
const preflightTemplate = fs.readFileSync(path.join(root, 'reviews/20261018_legacy_rpc_execute_preflight.sql'), 'utf8');
const rollbackTemplate = fs.readFileSync(path.join(root, 'reviews/20261018_legacy_rpc_execute_rollback.sql'), 'utf8');
let migration, rollback, preflight;
const signatures = [
  'public.apply_trade_to_market(text,integer,integer,bigint)',
  'public.contest_resolution(text,text,text,text)',
  'public.increment_market_contest_count(text)',
  'public.play_ensure_account_for_privy(text,text)',
];
// Independent copy of the four operator-supplied DEV pins, for drift detection.
const approvedDevHashes = [
  '2a1dcda58158076d11cc549e148d370379e9ec06352dfa0a2dc5876b0003755d',
  'db9226e4efb84cc1662e755f316aa668501597e57710298358deaef81abdcbf2',
  '12f1d0a1a64f2dd21846ea0c73d81633edbb65af6e67eb5b22db2632d29a4309',
  'ae7e20a411f0c2caca3caa970ede29702d274119d222272fc9e37b4b538dea94',
];
const declarations = [
  'apply_trade_to_market(text,integer,integer,bigint)',
  'contest_resolution(text,text,text,text)',
  'increment_market_contest_count(text)',
  'play_ensure_account_for_privy(text,text)',
];
function replacePin(sql, prefix, hash) {
  const start = sql.indexOf(prefix);
  assert.ok(start >= 0, `missing pin tuple ${prefix}`);
  const pinStart = start + prefix.length;
  const end = sql.indexOf(')', pinStart);
  assert.match(sql.slice(pinStart, end), /^(null::text|'[0-9a-f]{64}'(?:::text)?)$/);
  return sql.slice(0, pinStart) + (hash === null ? 'null::text' : `'${hash}'::text`) + sql.slice(end);
}
function recoveryPrefix(signature) {
  const needed = signature === signatures[0] ? 'null::text' : signature === signatures[1] ? "'anon'" : "'service_role'";
  return `('${signature}',${needed},`;
}
async function setup(verifier = true) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create role authenticator noinherit; grant anon,authenticated,service_role to authenticator;
    grant usage on schema public to anon,authenticated,service_role;
    create table public.unrelated_fixture(id integer);
    insert into public.unrelated_fixture values(42);
    create function public.apply_trade_to_market(text) returns integer language sql as 'select 7';`);
  if (verifier) await db.exec('create role referral_attribution_verifier noinherit nologin;');
  for (const declaration of declarations) {
    await db.exec(`create function public.${declaration} returns integer security definer
      language plpgsql as $$ begin raise exception 'business RPC must not run'; end $$;
      grant execute on function public.${declaration} to anon,authenticated,service_role;`);
  }
  // TEST FIXTURES ONLY: freeze pins before fault injection. These never modify
  // the on-disk scripts and are NOT operator-reviewed DEV definition hashes.
  migration = migrationTemplate;
  rollback = rollbackTemplate;
  preflight = preflightTemplate;
  for (const signature of signatures) {
    const hash = (await db.query(`select encode(sha256(convert_to(pg_get_functiondef($1::regprocedure),'UTF8')),'hex') as hash`, [signature])).rows[0].hash;
    migration = replacePin(migration, `('${signature}',`, hash);
    rollback = replacePin(rollback, recoveryPrefix(signature), hash);
    preflight = replacePin(preflight, recoveryPrefix(signature), hash);
  }
  return db;
}
async function snapshot(db) {
  return (await db.query(`select p.oid,p.proname,p.proowner,pg_get_functiondef(p.oid) as definition,
    (select jsonb_agg(jsonb_build_array(a.grantee,a.grantor,a.privilege_type,a.is_grantable)
      order by a.grantee,a.grantor,a.privilege_type) from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a) as acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by p.oid`)).rows;
}
async function expectAtomicFailure(db, sql, pattern) {
  const before = await snapshot(db);
  await assert.rejects(db.exec(sql), pattern);
  await db.exec('rollback; reset role;');
  assert.deepEqual(await snapshot(db), before, 'failed transaction changed functions/ACLs');
}
async function matrix(db) {
  for (let i = 0; i < signatures.length; i++) {
    for (const role of ['postgres', 'anon', 'authenticated', 'service_role', 'referral_attribution_verifier']) {
      const rows = (await db.query(`select has_function_privilege($1::text,$2::text,'EXECUTE') as allowed`, [role, signatures[i]])).rows;
      assert.equal(rows[0].allowed, role === 'postgres' || (i === 1 ? role === 'anon' : i > 1 && role === 'service_role'), `${signatures[i]} ${role}`);
    }
  }
}
let passed = 0;
async function test(name, fn, verifier = true) {
  const db = await setup(verifier);
  try { await fn(db); console.log(`PASS: ${name}`); passed++; } finally { await db.close(); }
}
(async () => {
  await test('confirmed baseline, read-only preflight, complete effective matrix, exact ACL rollback', async db => {
    const before = await snapshot(db);
    const reports = await db.exec(preflight);
    const baseline = reports.flatMap(r => r.rows || []).filter(r => 'matches_confirmed_dev_baseline' in r);
    assert.equal(baseline.length, 20);
    assert.ok(baseline.every(r => r.matches_confirmed_dev_baseline === true));
    assert.ok(baseline.every(r => r.matches_operator_reviewed_definition === true && r.definition_sha256 === r.reviewed_sha256));
    assert.deepEqual(await snapshot(db), before);
    await db.exec(migration);
    await matrix(db);
    const after = await snapshot(db);
    assert.deepEqual(after.map(({ acl, ...rest }) => rest), before.map(({ acl, ...rest }) => rest));
    const hardenedReports = await db.exec(preflight);
    const rights = hardenedReports.flatMap(r => r.rows || []).filter(r => 'expected_after_hardening' in r);
    assert.ok(rights.every(r => !r.matches_confirmed_dev_baseline && r.effective_execute === r.expected_after_hardening));
    await db.exec('set role referral_attribution_verifier;');
    for (const declaration of ["apply_trade_to_market('x',1,1,1)","contest_resolution('x','x','x','x')","increment_market_contest_count('x')","play_ensure_account_for_privy('x','x')"]) {
      await assert.rejects(db.exec(`select public.${declaration}`), /permission denied for function/);
    }
    await db.exec('reset role;');
    await db.exec(rollback);
    assert.deepEqual(await snapshot(db), before, 'rollback must restore ALL original explicit grants/grantors/options');
    assert.deepEqual((await db.query('select * from unrelated_fixture')).rows, [{ id: 42 }]);
  });
  await test('absent verifier then future NOINHERIT verifier has no access', async db => {
    await db.exec(migration);
    await db.exec('create role referral_attribution_verifier noinherit nologin;');
    await matrix(db);
  }, false);
  for (const [name, sql, error] of [
    ['extra explicit grantee', `create role unexpected; grant execute on function ${signatures[3]} to unexpected;`, /unexpected confirmed DEV ACL/],
    ['missing explicit authenticated grant', `revoke execute on function ${signatures[3]} from authenticated;`, /unexpected confirmed DEV ACL/],
    ['missing PUBLIC grant', `revoke execute on function ${signatures[0]} from public;`, /unexpected confirmed DEV ACL/],
    ['unexpected grant option', `grant execute on function ${signatures[2]} to anon with grant option;`, /unexpected confirmed DEV ACL/],
    ['different owner', `alter function ${signatures[0]} owner to service_role;`, /unexpected function type\/owner/],
    ['SECURITY INVOKER target', `alter function ${signatures[1]} security invoker;`, /unexpected function type\/owner/],
    ['missing exact signature', `drop function ${signatures[3]};`, /exact legacy signature missing/],
    ['verifier parent membership even with NOINHERIT', 'grant anon to referral_attribution_verifier;', /unexpected parent memberships/],
    ['unsafe verifier attributes', 'alter role referral_attribution_verifier superuser;', /unexpected role attributes/],
    ['inherited authenticated access detected by postflight', 'grant anon to authenticated;', /unexpected effective EXECUTE/],
    ['inherited service access detected by postflight', 'grant anon to service_role;', /unexpected effective EXECUTE/],
  ]) await test(name, async db => { await db.exec(sql); await expectAtomicFailure(db, migration, error); });
  await test('installer must be postgres', async db => {
    await db.exec('set role anon;');
    await expectAtomicFailure(db, migration, /run this reviewed migration as postgres/);
  });
  await test('repeated installation fails closed', async db => {
    await db.exec(migration); await expectAtomicFailure(db, migration, /unexpected confirmed DEV ACL/);
  });
  await test('rollback rejects unexpected intervening ACL changes atomically', async db => {
    await db.exec(migration);
    await db.exec(`grant execute on function ${signatures[3]} to authenticated;`);
    await expectAtomicFailure(db, rollback, /unexpected hardened ACL/);
  });
  await test('rollback refuses unhardened baseline', async db => {
    await expectAtomicFailure(db, rollback, /unexpected hardened ACL/);
  });
  await test('missing definition pins fail closed', async db => {
    const unpinnedMigration = replacePin(migrationTemplate, `('${signatures[0]}',`, null);
    const unpinnedRollback = replacePin(rollbackTemplate, recoveryPrefix(signatures[0]), null);
    await expectAtomicFailure(db, unpinnedMigration, /missing independently reviewed definition SHA-256/);
    await db.exec(migration);
    await expectAtomicFailure(db, unpinnedRollback, /missing independently reviewed definition SHA-256/);
  });
  await test('wrong or malformed reviewed hash aborts before ACL changes', async db => {
    const pinned = migration.match(/'[0-9a-f]{64}'::text/)[0];
    await expectAtomicFailure(db, migration.replace(pinned, `'${'0'.repeat(64)}'::text`), /operator-reviewed definition mismatch/);
    await expectAtomicFailure(db, migration.replace(pinned, "'invalid'::text"), /missing independently reviewed definition SHA-256/);
  });
  await test('changed definition after independent review is rejected', async db => {
    await db.exec(`create or replace function public.${declarations[0]} returns integer security definer language sql as 'select 99';`);
    await expectAtomicFailure(db, migration, /operator-reviewed definition mismatch/);
  });
  await test('rollback rejects post-install definition drift without restoring PUBLIC', async db => {
    await db.exec(migration);
    await db.exec(`create or replace function public.${declarations[2]} returns integer security definer language sql as 'select 99';`);
    await expectAtomicFailure(db, rollback, /operator-reviewed recovery definition mismatch/);
  });
  await test('actual SQL predicates reject duplicate/missing grantees despite five allowed entries', async db => {
    // SQL GRANT normalizes ACLs, so evaluate the actual guards on synthetic ACL
    // arrays rather than corrupting pg_proc to manufacture duplicate entries.
    for (const [script, end] of [[migration, 'unexpected confirmed DEV ACL baseline'], [rollback, 'original ACL not restored']]) {
      const marker = 'if routine.proacl is null or';
      const errorAt = script.indexOf(`then raise exception '${end}`);
      const start = script.lastIndexOf(marker, errorAt);
      assert.ok(start >= 0 && errorAt > start);
      const predicate = script.slice(start + 3, errorAt)
        .replaceAll('routine.proacl', '$1::aclitem[]').replaceAll('routine.proowner', "to_regrole('postgres')::oid");
      const expected = ['=X/postgres','postgres=X/postgres','anon=X/postgres','authenticated=X/postgres','service_role=X/postgres'];
      assert.equal((await db.query(`select (${predicate}) as rejected`, [`{${expected.join(',')}}`])).rows[0].rejected, false);
      for (let i = 0; i < expected.length; i++) {
        const corrupt = [...expected];
        corrupt[i] = expected[(i + 1) % expected.length];
        assert.equal((await db.query(`select (${predicate}) as rejected`, [`{${corrupt.join(',')}}`])).rows[0].rejected, true);
      }
    }
  });
  await test('all on-disk SQL scripts pin exactly the operator-approved DEV definitions', async db => {
    signatures.forEach((signature, index) => {
      for (const [sql, prefix] of [[migrationTemplate, `('${signature}',`], [rollbackTemplate, recoveryPrefix(signature)], [preflightTemplate, recoveryPrefix(signature)]]) {
        const start = sql.indexOf(prefix) + prefix.length;
        assert.ok(start >= prefix.length);
        assert.equal(sql.slice(start, sql.indexOf(')', start)), `'${approvedDevHashes[index]}'::text`);
      }
    });
    // Actual DEV pins must NOT authorize our unrelated local fixture definitions.
    await expectAtomicFailure(db, migrationTemplate, /operator-reviewed definition mismatch/);
    const reports = await db.exec(preflightTemplate);
    const rows = reports.flatMap(r => r.rows || []).filter(r => 'matches_operator_reviewed_definition' in r);
    assert.equal(rows.length, 20);
    assert.ok(rows.every(r => r.matches_operator_reviewed_definition === false));
    await db.exec(migration);
    await expectAtomicFailure(db, rollbackTemplate, /operator-reviewed recovery definition mismatch/);
  });
  await test('SQL SHA-256 agrees with independently computed UTF-8 hashes', async db => {
    assert.equal((await db.query("select current_setting('server_encoding') as encoding")).rows[0].encoding, 'UTF8');
    const definitions = (await snapshot(db)).map(r => r.definition);
    for (const text of [...definitions, 'FunMarket é 😀\n']) {
      const sqlHash = (await db.query("select encode(sha256(convert_to($1::text,'UTF8')),'hex') as hash", [text])).rows[0].hash;
      assert.equal(sqlHash, createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });
  console.log(`${passed} local PostgreSQL regression cases passed (PGlite); no hosted access.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
