// Entirely isolated: pg is mocked. No sockets, env files, real credentials or hosted SQL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const base = path.resolve(__dirname, '../src/lib/referralFinancial/attribution');
class AttributionError extends Error { constructor(message, status = 409) { super(message); this.status = status; } }
const A = 'referral_financial_login_a', B = 'referral_financial_login_b', verifier = 'referral_attribution_verifier';
const pools = [];
const ca = tls.rootCertificates.find(pem => {
  const c = new X509Certificate(pem);
  return c.ca && Date.parse(c.validFrom) <= Date.now() && Date.parse(c.validTo) > Date.now();
});
assert.ok(ca, 'public built-in root CA fixture required; no credential generation');
const configuration = () => ({
  REFERRAL_PG_HOST: 'aws-0-test.pooler.supabase.com', REFERRAL_PG_PORT: '6543',
  REFERRAL_PG_DATABASE: 'postgres', REFERRAL_PG_PROJECT_REF: 'gvdgsulnogkmtdbwftcs',
  REFERRAL_PG_USER: `${A}.gvdgsulnogkmtdbwftcs`,
  REFERRAL_PG_PASSWORD: 'LOCAL-PLACEHOLDER-NOT-A-CREDENTIAL', REFERRAL_PG_CA_CERT: ca,
});
const runtime = { env: {} }; // The module never sees the process's actual environment.
const identitySQL = 'SELECT session_user::text AS session_role, current_user::text AS active_role';
const commandSQL = 'SELECT public.referral_attribution_command($1::text, $2::jsonb) AS result';
function connection(config = {}) {
  let active = config.active || config.login || A;
  let transaction = false;
  const calls = [], releases = [];
  return {
    calls, releases,
    get active() { return active; },
    async query(sql, values) {
      calls.push({ sql, values });
      if (config.failure) { const error = config.failure(sql, calls); if (error) throw error; }
      if (sql.startsWith('BEGIN')) transaction = true;
      if (sql === 'SET LOCAL ROLE referral_attribution_verifier') {
        assert.equal(transaction, true); active = config.assumedRole || verifier;
      }
      if (sql === 'COMMIT' || sql === 'ROLLBACK') {
        assert.equal(transaction, true); transaction = false;
        if (!(sql === 'COMMIT' ? config.leakCommit : config.leakRollback)) active = config.login || A;
      }
      if (sql === identitySQL) return { rows: [{ session_role: config.login || A, active_role: active }] };
      if (sql === commandSQL) {
        assert.equal(transaction, true); assert.equal(active, verifier);
        return { rows: config.missingResult ? [] : [{ result: config.result || { did: 'did:privy:test', code: 'a'.repeat(32), hasReferrer: true } }] };
      }
      return { rows: [] };
    },
    release(destroy) { releases.push(destroy); },
  };
}
class MockPool {
  constructor(options) { this.options = options; this.client = connection(); this.ends = 0; this.connects = 0; pools.push(this); }
  on(name, listener) { assert.equal(name, 'error'); this.errorListener = listener; }
  async connect() { this.connects++; return this.client; }
  async end() { this.ends++; }
}
function load(name, modules = {}) {
  const filename = path.join(base, name);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'process', compiled)(name => {
    if (name === 'server-only') return {};
    if (name === './security') return { AttributionError };
    if (name === '../deployment') {
      const source = fs.readFileSync(path.join(base, '../deployment.ts'), 'utf8');
      const result = { exports: {} };
      new Function('require','module','exports','process',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(
        () => ({}),result,result.exports,runtime);
      return result.exports;
    }
    if (name === 'pg') return { Pool: MockPool };
    if (Object.hasOwn(modules, name)) return modules[name];
    return require(name);
  }, module, module.exports, runtime);
  return module.exports;
}
const pg = load('postgres.ts');
let groups = 0;
function pass(label) { console.log(`PASS ${++groups}: ${label}`); }
const unavailable = e => e instanceof AttributionError && e.status === 503 && e.message === 'Dedicated financial database unavailable';
async function run(config = {}, action = 'enroll', input = {}, login = A) {
  const client = connection(config); const pool = { connect: async () => client };
  return { client, promise: pg.financialPostgresAdapter(pool, login).command(action, input) };
}
(async () => {
  const valid = configuration();
  const parsed = pg.financialPostgresConfig(valid);
  assert.equal(parsed.login, A); assert.equal(parsed.options.ssl.rejectUnauthorized, true);
  assert.equal(parsed.options.ssl.servername, valid.REFERRAL_PG_HOST);
  assert.equal(parsed.options.ssl.checkServerIdentity, tls.checkServerIdentity);
  assert.equal(parsed.options.ssl.minVersion, 'TLSv1.2');
  assert.equal(parsed.options.options, ''); assert.equal(parsed.options.max, 1);
  assert.equal(parsed.options.sslnegotiation, 'postgres'); assert.equal(parsed.options.pipeline, false);
  assert.equal(parsed.options.client_encoding, 'UTF8');
  assert.equal(parsed.options.query_timeout, 10000); assert.equal(parsed.options.connectionString, undefined);
  const other = pg.financialPostgresConfig({ ...valid, REFERRAL_PG_USER: `${B}.gvdgsulnogkmtdbwftcs` });
  assert.equal(other.login, B);
  assert.equal(pg.financialPostgresConfig({ ...valid, REFERRAL_PG_CA_CERT: ca.replace(/\n/g, '\\n') }).options.ssl.ca, ca);
  pass('strict DEV A/B configuration, explicit CA/hostname verification and bounded pool');
  for (const name of Object.keys(valid)) {
    const invalid = { ...valid }; delete invalid[name];
    assert.throws(() => pg.financialPostgresConfig(invalid), unavailable, name);
  }
  pass('each missing dedicated variable fails closed');
  for (const changes of [
    { REFERRAL_PG_USER: 'postgres.gvdgsulnogkmtdbwftcs' }, { REFERRAL_PG_USER: verifier },
    { REFERRAL_PG_USER: A }, { REFERRAL_PG_USER: `${A}.wrongprojectwrongproj` },
    { REFERRAL_PG_USER: `${A}.gvdgsulnogkmtdbwftcs;SET ROLE postgres` },
    { REFERRAL_PG_PORT: '5432' }, { REFERRAL_PG_PORT: '6543 ' },
    { REFERRAL_PG_HOST: '127.0.0.1' }, { REFERRAL_PG_HOST: 'https://aws-0-test.pooler.supabase.com' },
    { REFERRAL_PG_HOST: 'aws-0-test.pooler.supabase.com.attacker.invalid' },
    { REFERRAL_PG_PROJECT_REF: 'another-project' }, { REFERRAL_PG_DATABASE: 'template1' },
    { REFERRAL_PG_PASSWORD: ' ' }, { REFERRAL_PG_CA_CERT: 'not a certificate' },
    { REFERRAL_PG_CA_CERT: ca + '\n-----BEGIN PRIVATE KEY-----\nREJECT\n' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { PGOPTIONS: '-c role=postgres' }, { PGREPLICATION: 'database' }, { PGBINARY: 'true' }, { NODE_PG_FORCE_NATIVE: '1' },
  ]) assert.throws(() => pg.financialPostgresConfig({ ...valid, ...changes }), unavailable);
  pass('administrative/bare/wrong-project logins, insecure TLS, malformed CA/host/port denied');
  runtime.env = { DATABASE_URL: 'IGNORED-PLACEHOLDER', PGPASSWORD: 'IGNORED-PLACEHOLDER',
    SUPABASE_SERVICE_ROLE_KEY: 'IGNORED-PLACEHOLDER', REFERRAL_ATTRIBUTION_VERIFIER_JWT: 'IGNORED-PLACEHOLDER' };
  assert.throws(() => pg.attributionPostgres(), unavailable); assert.equal(pools.length, 0);
  pass('no generic PostgreSQL/admin/service-role/JWT fallback or network pool without config');
  for (const login of [A, B]) {
    const { client, promise } = await run({ login }, 'enroll', { did: "did:privy:'; DROP TABLE x;--" }, login);
    const result = await promise; assert.equal(result.hasReferrer, true);
    const sql = client.calls.map(c => c.sql);
    assert.equal(sql[0], 'BEGIN ISOLATION LEVEL READ COMMITTED');
    assert.equal(sql[1], identitySQL); assert.equal(sql.at(-2), 'COMMIT'); assert.equal(sql.at(-1), identitySQL);
    assert.equal(sql.filter(q => q === commandSQL).length, 1);
    const call = client.calls.find(c => c.sql === commandSQL);
    assert.deepEqual(call.values, ['enroll', JSON.stringify({ did: "did:privy:'; DROP TABLE x;--" })]);
    assert.equal(sql.some(q => q.includes('DROP TABLE')), false);
    assert.deepEqual(client.releases, [false]); assert.equal(client.active, login);
  }
  pass('same acquired client, A/B identities, SET LOCAL, bound SQL, unchanged JSON and COMMIT reset');
  for (const result of [true, ['array-contract'], { amount: '9223372036854775807' }]) {
    const execution = await run({ result }); assert.deepEqual(await execution.promise, result);
  }
  pass('JSON contracts and integer strings preserved without floating-point conversion');
  for (const config of [{ login: 'postgres' }, { active: verifier }, { assumedRole: 'postgres' }]) {
    const execution = await run(config); await assert.rejects(execution.promise, unavailable);
    assert.equal(execution.client.calls.some(c => c.sql === commandSQL), false);
    assert.deepEqual(execution.client.releases, [true]);
  }
  pass('wrong session LOGIN, leaked initial role or failed SET LOCAL identity blocks execution');
  for (const [code, message, status, expected] of [
    ['P0001', 'financial referrer is immutable', 409, 'financial referrer is immutable'],
    ['P0001', 'wallet belongs to another identity', 409, 'wallet belongs to another identity'],
    ['P0002', 'unknown financial invite', 404, 'unknown financial invite'],
    ['42501', 'private server detail', 403, 'Financial attribution operation is not authorized'],
    ['23505', 'private constraint detail', 409, 'Financial attribution input conflicts with existing or invalid data'],
  ]) {
    const execution = await run({ failure: sql => sql === commandSQL ? Object.assign(new Error(message), { code, detail: 'DO NOT EXPOSE', hint: 'DO NOT EXPOSE' }) : null });
    await assert.rejects(execution.promise, e => e instanceof AttributionError && e.status === status && e.message === expected && !('detail' in e));
    assert.ok(execution.client.calls.some(c => c.sql === 'ROLLBACK'));
    assert.equal(execution.client.active, A); assert.deepEqual(execution.client.releases, [false]);
  }
  pass('allowlisted business errors/statuses retained only after rollback and clean role verification');
  for (const code of ['P0001', '08006', '28P01', '40001', '40P01', '57014', undefined]) {
    const execution = await run({ failure: sql => sql === commandSQL ? Object.assign(new Error('PRIVATE CONNECTION DETAILS'), { code }) : null });
    await assert.rejects(execution.promise, unavailable); assert.deepEqual(execution.client.releases, [true]);
  }
  pass('unknown SQL/network/auth/deadlock/timeout errors redacted; no retry');
  for (const config of [
    { failure: sql => sql === 'COMMIT' ? new Error('lost COMMIT acknowledgment') : null },
    { failure: sql => sql === commandSQL || sql === 'ROLLBACK' ? new Error('failed rollback') : null },
    { leakCommit: true },
    { leakRollback: true, failure: sql => sql === commandSQL ? Object.assign(new Error('financial referrer is immutable'), { code: 'P0001' }) : null },
    { missingResult: true },
  ]) {
    const execution = await run(config); await assert.rejects(execution.promise, unavailable);
    assert.deepEqual(execution.client.releases, [true]);
    assert.ok(execution.client.calls.filter(c => c.sql === commandSQL).length <= 1);
  }
  pass('ambiguous COMMIT, broken rollback, leaked roles and malformed results discard the connection');
  for (const failure of [
    sql => sql.startsWith('BEGIN') ? new Error('lost BEGIN acknowledgment') : null,
    sql => sql === 'SET LOCAL ROLE referral_attribution_verifier' ? new Error('role configuration failure') : null,
    (sql, calls) => sql === identitySQL && calls.some(c => c.sql === 'COMMIT') ? new Error('post-COMMIT transport failure') : null,
  ]) {
    const execution = await run({ failure }); await assert.rejects(execution.promise, unavailable);
    assert.deepEqual(execution.client.releases, [true]);
    assert.ok(execution.client.calls.filter(c => c.sql === commandSQL).length <= 1);
  }
  pass('BEGIN acknowledgment, role setup and post-COMMIT verification failures are closed/discarded');
  const independent = [];
  const parallelAdapter = pg.financialPostgresAdapter({ connect: async () => {
    const client = connection(); independent.push(client); return client;
  } }, A);
  await Promise.all([parallelAdapter.command('enroll', { did: 'did:privy:one' }), parallelAdapter.command('enroll', { did: 'did:privy:two' })]);
  assert.equal(independent.length, 2);
  for (const client of independent) {
    assert.equal(client.calls.filter(c => c.sql === commandSQL).length, 1);
    assert.equal(client.active, A); assert.deepEqual(client.releases, [false]);
  }
  let businessFailure = true;
  const reusable = connection({ failure: sql => {
    if (sql !== commandSQL || !businessFailure) return null;
    businessFailure = false; return Object.assign(new Error('financial referrer is immutable'), { code: 'P0001' });
  } });
  const reusedAdapter = pg.financialPostgresAdapter({ connect: async () => reusable }, A);
  await assert.rejects(reusedAdapter.command('enroll', {}), e => e.status === 409);
  await reusedAdapter.command('enroll', {});
  assert.deepEqual(reusable.releases, [false, false]); assert.equal(reusable.active, A);
  pass('parallel commands keep their own acquired client; a clean rolled-back client can be reused');
  await assert.rejects(pg.financialPostgresAdapter({ connect: async () => { throw new Error('PRIVATE AUTH FAILURE'); } }, A).command('enroll', {}), unavailable);
  pass('pool connection failures are opaque 503s');
  let acquisitions = 0;
  const adapter = pg.financialPostgresAdapter({ connect: async () => { acquisitions++; throw Error('must not connect'); } }, A);
  const cyclic = {}; cyclic.self = cyclic;
  for (const [action, input] of [['enroll; SELECT 1', {}], ['enroll', []], ['enroll', cyclic], ['enroll', { n: 1n }], ['enroll', { toJSON: () => undefined }]]) {
    await assert.rejects(adapter.command(action, input), e => e instanceof AttributionError && e.status === 400);
  }
  assert.equal(acquisitions, 0); assert.throws(() => pg.financialPostgresAdapter({}, 'postgres'), unavailable);
  pass('action injection and unserializable input rejected before acquisition');
  runtime.env = configuration();
  const first = pg.attributionPostgres(); assert.equal(pools.length, 1);
  assert.equal(pg.attributionPostgres(), first); assert.equal(pools[0].connects, 0);
  assert.doesNotThrow(() => pools[0].errorListener(new Error('PRIVATE IDLE FAILURE')));
  runtime.env = { ...configuration(), REFERRAL_PG_USER: `${B}.gvdgsulnogkmtdbwftcs` };
  assert.notEqual(pg.attributionPostgres(), first); assert.equal(pools[0].ends, 1);
  delete runtime.env.REFERRAL_PG_PASSWORD;
  assert.throws(() => pg.attributionPostgres(), unavailable); assert.equal(pools[1].ends, 1);
  pass('lazy pool reuse, rotation/drain, missing config revalidation and safe idle-error handling');
  const database = load('database.ts', { './postgres': { attributionPostgres: () => ({ command: async (action, input) => ({ action, input }) }) } });
  assert.deepEqual(await database.attributionCommand('enroll', { test: true }), { action: 'enroll', input: { test: true } });
  const source = fs.readFileSync(path.join(base, 'database.ts'), 'utf8');
  for (const forbidden of ['createClient', '.rpc(', 'REFERRAL_ATTRIBUTION_VERIFIER_JWT', 'SERVICE_ROLE']) assert.equal(source.includes(forbidden), false);
  pass('existing attributionCommand interface wired only to dedicated PostgreSQL');
  console.log(`RESULT: ${groups} isolated groups PASS; no database connections attempted.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
