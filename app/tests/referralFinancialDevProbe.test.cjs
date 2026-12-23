'use strict';
// Simulations only: never load a private file, instantiate pg, or open a socket.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const filename = path.resolve(__dirname, '../scripts/referral-financial-dev-probe.cjs');
const source = fs.readFileSync(filename, 'utf8');
const { runFinancialPostgresProbe } = require(filename); // Import must be inert.
const LOGIN = 'referral_financial_login_a';
const VERIFIER = 'referral_attribution_verifier';
const IDENTITY = 'SELECT session_user::text AS session_role, current_user::text AS active_role';
const READ_ONLY = "SELECT current_setting('transaction_read_only') AS read_only";
const COMMAND = 'SELECT public.referral_attribution_command($1::text, $2::jsonb) AS result';
let groups = 0;
function pass(label) { console.log(`PASS ${++groups}: ${label}`); }
function simulated(options = {}) {
  let active = options.active || LOGIN;
  let transaction = false, aborted = false;
  const calls = [], releases = [], listeners = {};
  let ends = 0, connects = 0;
  const client = {
    on(event, listener) { listeners[event] = listener; },
    connection: { stream: options.noStream ? undefined : {
      encrypted: options.encrypted ?? true, authorized: options.authorized ?? true,
      getProtocol: () => options.protocol || 'TLSv1.3',
    } },
    async query(sql, values) {
      calls.push({ sql, values });
      if (options.failure) { const error = options.failure(sql, calls); if (error) throw error; }
      if (sql === 'ROLLBACK') {
        transaction = false; aborted = false;
        active = options.leakedRole ? VERIFIER : LOGIN;
        return { rows: [] };
      }
      assert.equal(aborted, false, 'no SQL except ROLLBACK after the intentional failure');
      if (sql === IDENTITY) return { rows: [{ session_role: options.login || LOGIN, active_role: active }] };
      if (sql === 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY') {
        transaction = true; return { rows: [] };
      }
      if (sql === READ_ONLY) {
        assert.equal(transaction, true);
        return { rows: [{ read_only: options.writable || (options.writableAfterRole && active === VERIFIER) ? 'off' : 'on' }] };
      }
      if (sql === 'SET LOCAL ROLE referral_attribution_verifier') {
        assert.equal(transaction, true); active = options.assumed || VERIFIER; return { rows: [] };
      }
      if (sql === COMMAND) {
        assert.equal(transaction, true); assert.equal(active, VERIFIER);
        assert.deepEqual(Array.from(values), ['__c223_read_only_probe__', '{}']);
        assert.equal(calls.filter(c => c.sql === READ_ONLY).length, 2);
        if (options.unexpectedSuccess) return { rows: [{ result: 'must not be accepted' }] };
        aborted = true;
        throw Object.assign(new Error(options.message || 'verified Privy DID required'), {
          code: options.code || 'P0001', detail: 'SYNTHETIC-PRIVATE-CANARY',
        });
      }
      assert.ok([
        'SET LOCAL search_path = pg_catalog', "SET LOCAL statement_timeout = '5000ms'",
        "SET LOCAL lock_timeout = '2000ms'", "SET LOCAL idle_in_transaction_session_timeout = '5000ms'",
      ].includes(sql), 'unexpected SQL must never run');
      assert.equal(transaction, true); return { rows: [] };
    },
    release(destroy) {
      releases.push(destroy);
      if (options.asyncClientError) listeners.error(new Error('SYNTHETIC-PRIVATE-CANARY'));
      if (options.releaseFailure) throw new Error('SYNTHETIC-PRIVATE-CANARY');
    },
  };
  const pool = {
    async connect() { connects++; if (options.connectFailure) throw new Error('SYNTHETIC-PRIVATE-CANARY'); return client; },
    async end() { ends++; if (options.endFailure) throw new Error('SYNTHETIC-PRIVATE-CANARY'); },
  };
  return {
    calls, releases, get ends() { return ends; }, get connects() { return connects; },
    open: () => ({ pool, login: options.configuredLogin || LOGIN }),
  };
}
function redacted(report) {
  assert.deepEqual(Object.keys(report).sort(), ['checks', 'result']);
  assert.ok(['PASS', 'FAIL'].includes(report.result));
  for (const value of Object.values(report.checks)) assert.ok(['PASS', 'FAIL', 'NOT_TESTED'].includes(value));
  assert.equal(JSON.stringify(report).includes('CANARY'), false);
}
async function failure(options, stage, commandExpected = false) {
  const fake = simulated(options);
  const report = await runFinancialPostgresProbe(fake.open);
  redacted(report); assert.equal(report.result, 'FAIL'); assert.equal(report.checks[stage], 'FAIL');
  assert.equal(fake.calls.some(c => c.sql === COMMAND), commandExpected);
  assert.equal(fake.ends, 1);
  if (!options.connectFailure && !options.configuredLogin) assert.deepEqual(fake.releases, [true]);
  return { fake, report };
}
(async () => {
  const happy = simulated();
  const report = await runFinancialPostgresProbe(happy.open);
  assert.equal(report.result, 'PASS'); redacted(report);
  for (const status of Object.values(report.checks)) assert.equal(status, 'PASS');
  assert.equal(happy.connects, 1); assert.equal(happy.ends, 1); assert.deepEqual(happy.releases, [true]);
  assert.equal(happy.calls[0].sql, IDENTITY);
  assert.equal(happy.calls[1].sql, 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
  assert.deepEqual(happy.calls.slice(-2).map(c => c.sql), ['ROLLBACK', IDENTITY]);
  assert.equal(happy.calls.filter(c => c.sql === COMMAND).length, 1);
  assert.equal(happy.calls.some(c => /\bCOMMIT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b/.test(c.sql)), false);
  pass('TLS/LOGIN, explicit READ ONLY, temporary role, exact rejection, ROLLBACK/reset and close');
  const missing = await runFinancialPostgresProbe(() => { throw new Error('SYNTHETIC-PRIVATE-CANARY'); });
  assert.equal(missing.checks.CONFIGURATION, 'FAIL'); assert.equal(missing.checks.TLS, 'NOT_TESTED'); redacted(missing);
  const wrong = await failure({ configuredLogin: 'referral_financial_login_b' }, 'CONFIGURATION');
  assert.equal(wrong.fake.connects, 0);
  pass('missing config and B LOGIN rejected before connecting; constructed pool still closed');
  for (const options of [{ connectFailure: true }, { encrypted: false }, { authorized: false }, { protocol: 'TLSv1.1' }, { noStream: true }]) {
    const result = await failure(options, 'TLS'); assert.equal(result.fake.calls.length, 0);
  }
  pass('network/TLS/CA authorization failures block all SQL and close resources');
  for (const options of [{ login: 'postgres' }, { active: VERIFIER }]) {
    const result = await failure(options, 'LOGIN');
    assert.equal(result.fake.calls.some(c => c.sql.startsWith('BEGIN')), false);
  }
  pass('wrong effective LOGIN or dirty role rejected before transaction');
  await failure({ writable: true }, 'READ_ONLY');
  await failure({ writableAfterRole: true }, 'READ_ONLY');
  pass('READ ONLY checked before and after SET ROLE, failure blocks diagnostic command');
  await failure({ assumed: 'postgres' }, 'TEMPORARY_ROLE');
  await failure({ failure: sql => sql === 'SET LOCAL ROLE referral_attribution_verifier' ? new Error('SYNTHETIC-PRIVATE-CANARY') : null }, 'TEMPORARY_ROLE');
  pass('failed/wrong SET ROLE triggers rollback, without invoking the RPC');
  for (const options of [{ code: '42501' }, { code: '25006' }, { message: 'different exception' }, { unexpectedSuccess: true }]) {
    const result = await failure(options, 'EXPECTED_REJECTION', true);
    assert.equal(result.report.checks.ROLLBACK, 'PASS'); assert.equal(result.report.checks.ROLE_RESTORED, 'PASS');
  }
  pass('permission/read-only/unknown errors and unexpected success never count as expected rejection');
  const brokenRollback = await failure({ failure: sql => sql === 'ROLLBACK' ? new Error('SYNTHETIC-PRIVATE-CANARY') : null }, 'ROLLBACK', true);
  assert.equal(brokenRollback.report.checks.ROLE_RESTORED, 'NOT_TESTED');
  await failure({ leakedRole: true }, 'ROLE_RESTORED', true);
  pass('rollback failure or role leakage fails closed and destroys the client');
  for (const options of [{ releaseFailure: true }, { endFailure: true }, { asyncClientError: true }]) await failure(options, 'CLOSED', true);
  pass('client/pool close and asynchronous driver errors are redacted and never PASS');
  // Exercise only the CLI's failure path in a sandbox, with no real environment.
  let output = '';
  const fakeProcess = { env: {}, stdout: { write: value => { output += value; } }, exitCode: 0 };
  const cliModule = { exports: {} };
  function localRequire(name) {
    assert.ok(['node:fs', 'node:path'].includes(name), 'no adapter/driver loading on absent configuration');
    return require(name);
  }
  localRequire.main = cliModule;
  vm.runInNewContext(source, { require: localRequire, module: cliModule, process: fakeProcess,
    __dirname: path.dirname(filename), setTimeout, clearTimeout, console: { log() { throw Error('must not log'); } } });
  await new Promise(resolve => setImmediate(resolve));
  const cliReport = JSON.parse(output);
  redacted(cliReport); assert.equal(cliReport.result, 'FAIL'); assert.equal(fakeProcess.exitCode, 1);
  pass('CLI emits only fixed JSON statuses, exits nonzero and never opens a connection without config');
  // Full CLI success path through the actual TS loader/configuration/shared pool
  // factory, but pg and the process environment remain strictly simulated.
  const { X509Certificate } = require('node:crypto');
  const ca = require('node:tls').rootCertificates.find(pem => {
    const cert = new X509Certificate(pem);
    return cert.ca && Date.parse(cert.validFrom) <= Date.now() && Date.parse(cert.validTo) > Date.now();
  });
  const complete = simulated();
  const sandboxModule = { exports: {} };
  let completeOutput = '', passedOptions;
  const sandboxProcess = { env: {
    REFERRAL_PG_HOST: 'aws-0-test.pooler.supabase.com', REFERRAL_PG_PORT: '6543',
    REFERRAL_PG_DATABASE: 'postgres', REFERRAL_PG_PROJECT_REF: 'gvdgsulnogkmtdbwftcs',
    REFERRAL_PG_USER: `${LOGIN}.gvdgsulnogkmtdbwftcs`,
    REFERRAL_PG_PASSWORD: 'LOCAL-PLACEHOLDER-NOT-A-CREDENTIAL', REFERRAL_PG_CA_CERT: ca,
  }, stdout: { write: value => { completeOutput += value; } }, exitCode: 0 };
  function sandboxRequire(name) {
    if (name === 'node:fs') return { readFileSync(file, encoding) {
      assert.ok(['postgres.ts', 'security.ts', 'deployment.ts'].includes(path.basename(file)), 'only local adapter TS may be read');
      return fs.readFileSync(file, encoding);
    } };
    if (name === 'pg') return { Pool: class {
      constructor(options) { passedOptions = options; Object.assign(this, complete.open().pool); }
      on(event) { assert.equal(event, 'error'); }
    } };
    assert.ok(['node:path', 'node:crypto', 'node:tls', 'typescript', 'tweetnacl', 'bs58'].includes(name), 'unexpected dependency');
    return require(name);
  }
  sandboxRequire.main = sandboxModule;
  vm.runInNewContext(source, { require: sandboxRequire, module: sandboxModule, process: sandboxProcess,
    __dirname: path.dirname(filename), setTimeout, clearTimeout });
  await new Promise(resolve => setImmediate(resolve));
  const fullReport = JSON.parse(completeOutput);
  redacted(fullReport); assert.equal(fullReport.result, 'PASS', JSON.stringify(fullReport)); assert.equal(sandboxProcess.exitCode, 0);
  assert.equal(passedOptions.ssl.rejectUnauthorized, true); assert.equal(passedOptions.ssl.ca, ca);
  assert.equal(passedOptions.port, 6543); assert.equal(passedOptions.max, 1);
  assert.equal(complete.connects, 1); assert.equal(complete.ends, 1);
  pass('full CLI/TS adapter/config/shared pool path passes with a mock pg driver and no private file');
  assert.ok(source.includes('loadAdapter().createFinancialPostgresPool()'));
  assert.equal(/new\s+(?:Pool|Client)\s*\(/.test(source), false);
  assert.equal(source.includes('process.env.REFERRAL_PG_PASSWORD'), false);
  pass('launcher reuses adapter pool factory; no second connection implementation or credential printer');
  console.log(`RESULT: ${groups} simulated probe groups PASS; no private file or database accessed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
