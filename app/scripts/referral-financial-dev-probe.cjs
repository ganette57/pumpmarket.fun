'use strict';

// Explicit CLI only. Importing this file opens no socket and reads no private env file.
// Node --env-file loads operator credentials; this script never reads/prints that file.
const fs = require('node:fs');
const path = require('node:path');
const LOGIN = 'referral_financial_login_a';
const VERIFIER = 'referral_attribution_verifier';
const IDENTITY_SQL = 'SELECT session_user::text AS session_role, current_user::text AS active_role';
const READ_ONLY_SQL = "SELECT current_setting('transaction_read_only') AS read_only";
const COMMAND_SQL = 'SELECT public.referral_attribution_command($1::text, $2::jsonb) AS result';
const STEPS = ['CONFIGURATION', 'TLS', 'LOGIN', 'READ_ONLY', 'TEMPORARY_ROLE',
  'EXPECTED_REJECTION', 'ROLLBACK', 'ROLE_RESTORED', 'CLOSED'];

function loadAdapter() {
  // Local Node 20 does not execute TS directly; transpile only these two known
  // server modules in memory, without emitting files or altering global require.
  const ts = require('typescript');
  const base = path.resolve(__dirname, '../src/lib/referralFinancial/attribution');
  const cache = new Map();
  function load(name) {
    if (!['postgres.ts', 'security.ts', '../deployment.ts'].includes(name)) throw new Error('diagnostic load failed');
    if (cache.has(name)) return cache.get(name);
    const compiled = ts.transpileModule(fs.readFileSync(path.join(base, name), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    new Function('require', 'module', 'exports', compiled)(dependency => {
      if (dependency === 'server-only') return {}; // Standalone server process, not a browser.
      if (dependency === './security') return load('security.ts');
      if (dependency === '../deployment') return load('../deployment.ts');
      if (dependency.startsWith('.')) throw new Error('diagnostic load failed');
      return require(dependency);
    }, module, module.exports);
    cache.set(name, module.exports);
    return module.exports;
  }
  return load('postgres.ts');
}

function openDiagnosticPool() {
  // Fail before constructing any pool if the operator accidentally selects B.
  if (process.env.REFERRAL_PG_USER !== `${LOGIN}.gvdgsulnogkmtdbwftcs`
    || process.env.NODE_DEBUG || process.env.DEBUG || process.env.NODE_PG_FORCE_NATIVE) {
    throw new Error('diagnostic configuration rejected');
  }
  return loadAdapter().createFinancialPostgresPool();
}

async function identity(client, active = LOGIN) {
  const { rows } = await client.query(IDENTITY_SQL);
  if (rows.length !== 1 || rows[0].session_role !== LOGIN || rows[0].active_role !== active) {
    throw new Error('unexpected diagnostic identity');
  }
}

async function endPool(pool) {
  let timer;
  try {
    await Promise.race([
      pool.end(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('close failed')), 6000); }),
    ]);
  } finally { clearTimeout(timer); }
}

/** Test seam: simulated factories only in unit tests; the CLI always uses the adapter. */
async function runFinancialPostgresProbe(open = openDiagnosticPool) {
  const checks = Object.fromEntries(STEPS.map(step => [step, 'NOT_TESTED']));
  let stage = 'CONFIGURATION';
  let pool, client;
  let transactionOpen = false;
  let failed = false;
  let clientError = false;
  try {
    const opened = open();
    pool = opened.pool;
    if (opened.login !== LOGIN) throw new Error('diagnostic login rejected');
    checks.CONFIGURATION = 'PASS';
    stage = 'TLS';
    client = await pool.connect();
    // Prevent asynchronous driver errors from reaching Node's uncaught-error
    // printer while the client is checked out. Never inspect or print the error.
    client.on('error', () => { clientError = true; });
    const stream = client.connection?.stream;
    if (!stream || stream.encrypted !== true || stream.authorized !== true
      || typeof stream.getProtocol !== 'function' || !['TLSv1.2', 'TLSv1.3'].includes(stream.getProtocol())) {
      throw new Error('TLS validation failed');
    }
    checks.TLS = 'PASS';
    stage = 'LOGIN';
    await identity(client);
    checks.LOGIN = 'PASS';
    stage = 'READ_ONLY';
    transactionOpen = true; // Covers a lost BEGIN acknowledgement as well.
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
    await client.query('SET LOCAL search_path = pg_catalog');
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    await client.query("SET LOCAL lock_timeout = '2000ms'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '5000ms'");
    let readonly = await client.query(READ_ONLY_SQL);
    if (readonly.rows.length !== 1 || readonly.rows[0].read_only !== 'on') throw new Error('read-only not active');
    checks.READ_ONLY = 'PASS';
    stage = 'TEMPORARY_ROLE';
    await client.query('SET LOCAL ROLE referral_attribution_verifier');
    await identity(client, VERIFIER);
    checks.TEMPORARY_ROLE = 'PASS';
    stage = 'READ_ONLY';
    readonly = await client.query(READ_ONLY_SQL);
    if (readonly.rows.length !== 1 || readonly.rows[0].read_only !== 'on') throw new Error('read-only not active');
    stage = 'EXPECTED_REJECTION';
    let rejected = false;
    try {
      // No DID, wallet, invite, signature or valid action. The reviewed RPC raises
      // before its first lock/write. READ ONLY is an independent second barrier.
      await client.query(COMMAND_SQL, ['__c223_read_only_probe__', '{}']);
    } catch (error) {
      rejected = error?.code === 'P0001' && error?.message === 'verified Privy DID required';
    }
    if (!rejected) throw new Error('unexpected diagnostic response');
    checks.EXPECTED_REJECTION = 'PASS';
  } catch {
    checks[stage] = 'FAIL';
    failed = true;
  } finally {
    if (transactionOpen && client) {
      try {
        await client.query('ROLLBACK');
        checks.ROLLBACK = 'PASS';
        try {
          // In transaction pooling this verifies the frontend's next backend;
          // PostgreSQL itself resets SET LOCAL at the previous transaction end.
          await identity(client);
          checks.ROLE_RESTORED = 'PASS';
        } catch { checks.ROLE_RESTORED = 'FAIL'; failed = true; }
      } catch { checks.ROLLBACK = 'FAIL'; failed = true; }
    }
    let closed = true;
    if (client) {
      try { client.release(true); } catch { closed = false; }
    }
    if (pool) {
      try { await endPool(pool); } catch { closed = false; }
      checks.CLOSED = closed ? 'PASS' : 'FAIL';
      if (!closed) failed = true;
    }
  }
  if (clientError) { checks.CLOSED = 'FAIL'; failed = true; }
  return { result: !failed && STEPS.every(step => checks[step] === 'PASS') ? 'PASS' : 'FAIL', checks };
}

function writeReport(report) {
  // Only fixed statuses and labels. Never serialize errors/clients/pools/config.
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

if (require.main === module) {
  runFinancialPostgresProbe().then(report => {
    writeReport(report);
    process.exitCode = report.result === 'PASS' ? 0 : 1;
  }).catch(() => {
    writeReport({ result: 'FAIL', checks: Object.fromEntries(STEPS.map(step =>
      [step, step === 'CONFIGURATION' ? 'FAIL' : 'NOT_TESTED'])) });
    process.exitCode = 1;
  });
}

module.exports = { runFinancialPostgresProbe };
