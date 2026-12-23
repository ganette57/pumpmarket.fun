'use strict';

// Operator opt-in only. No .env loader, credentials discovery or application API calls.
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { PublicKey } = require('@solana/web3.js');
const bs58Module = require('bs58');
const bs58 = bs58Module.default || bs58Module;
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const PROGRAM = 'DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ';
const REQUIRED = ['ADMIN_RATE_LIMIT_REDIS_REST_URL', 'ADMIN_RATE_LIMIT_REDIS_REST_TOKEN',
  'ADMIN_SOLANA_CLUSTER', 'ADMIN_SOLANA_RPC_URL', 'ADMIN_SOLANA_GENESIS_HASH', 'ADMIN_SOLANA_PROGRAM_ID'];
const COUNTER = "redis.call('SET',KEYS[1],0,'EX',tonumber(ARGV[1]),'NX'); return redis.call('INCR',KEYS[1])";
function assert(value) { if (!value) throw new Error('DIAGNOSTIC_CHECK_FAILED'); }
function publicKey(value) { try { return new PublicKey(value).toBase58() === value; } catch { return false; } }
function signature(value) { try { return bs58.decode(value).length === 64 && bs58.encode(bs58.decode(value)) === value; } catch { return false; } }
function config(env) {
  const result = {};
  for (const key of REQUIRED) result[key] = typeof env[key] === 'string' && !!env[key].trim();
  for (const key of ['ADMIN_RATE_LIMIT_REDIS_REST_URL', 'ADMIN_SOLANA_RPC_URL']) {
    try {
      const url = new URL(env[key]);
      result[key] = url.protocol === 'https:' && !url.username && !url.password && !url.hash;
      if (key === 'ADMIN_RATE_LIMIT_REDIS_REST_URL') result[key] &&= url.pathname === '/' && !url.search;
    } catch { result[key] = false; }
  }
  result.ADMIN_SOLANA_CLUSTER = env.ADMIN_SOLANA_CLUSTER === 'mainnet-beta';
  result.ADMIN_SOLANA_GENESIS_HASH = env.ADMIN_SOLANA_GENESIS_HASH === GENESIS;
  result.ADMIN_SOLANA_PROGRAM_ID = env.ADMIN_SOLANA_PROGRAM_ID === PROGRAM && publicKey(env.ADMIN_SOLANA_PROGRAM_ID);
  if (env.ADMIN_DIAGNOSTIC_TX_SIGNATURE) result.ADMIN_DIAGNOSTIC_TX_SIGNATURE = signature(env.ADMIN_DIAGNOSTIC_TX_SIGNATURE);
  return result;
}
async function run(env, options = {}) {
  const transport = options.fetch || globalThis.fetch;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const results = [];
  const record = (check, status) => { const item = { check, status }; results.push(item); options.report?.(item); };
  const settings = config(env);
  for (const [key, valid] of Object.entries(settings)) record(`CONFIG_${key}`,
    valid ? 'PASS' : typeof env[key] === 'string' && env[key].trim() ? 'FAIL' : 'NON TESTÉ');
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    record('TLS_RUNTIME', 'FAIL'); return results;
  }
  if (options.checkOnly) return results;
  async function json(url, payload, headers) {
    const response = await transport(url, { method: 'POST', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(5000), headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
    assert(response.ok); return response.json();
  }
  const redisReady = settings.ADMIN_RATE_LIMIT_REDIS_REST_URL && settings.ADMIN_RATE_LIMIT_REDIS_REST_TOKEN;
  if (!redisReady) record('REDIS_CONNECTED_TESTS', 'NON TESTÉ');
  else {
    const prefix = `admin-security-diagnostic:{${randomUUID()}}:`;
    const keys = ['atomic', 'expiry', 'ip', 'global', 'global-limit'].map(name => prefix + name);
    // Only these exact, fresh keys can ever be passed to Redis. No SCAN/KEYS/FLUSH.
    async function redis(command, ...args) {
      const data = await json(env.ADMIN_RATE_LIMIT_REDIS_REST_URL, [command, ...args],
        { authorization: `Bearer ${env.ADMIN_RATE_LIMIT_REDIS_REST_TOKEN}` });
      assert(!data.error && Object.hasOwn(data, 'result')); return data.result;
    }
    try {
      assert(await redis('PING') === 'PONG'); record('REDIS_CONNECTION', 'PASS');
      // Wait for every in-flight write before cleanup, even if one request fails.
      const settled = await Promise.allSettled(Array.from({ length: 12 }, () => redis('EVAL', COUNTER, '1', keys[0], '60')));
      assert(settled.every(item => item.status === 'fulfilled'));
      const increments = settled.map(item => item.value);
      assert(increments.sort((a, b) => a - b).every((value, index) => value === index + 1));
      const ttl = await redis('TTL', keys[0]); assert(Number.isInteger(ttl) && ttl > 0 && ttl <= 60);
      record('REDIS_ATOMIC_INCREMENT_AND_TTL', 'PASS');
      await redis('EVAL', COUNTER, '1', keys[1], '2');
      await sleep(2300); assert(await redis('EXISTS', keys[1]) === 0); record('REDIS_EXPIRATION', 'PASS');
      // Reuse the literal production Lua, rather than introducing another limiter.
      const source = readFileSync(path.join(__dirname, '../src/lib/adminRateLimit.ts'), 'utf8');
      const lua = source.match(/const SCRIPT = `([^`]+)`;/)?.[1]; assert(lua);
      for (let i = 0; i < 6; i++) {
        const value = await redis('EVAL', lua, '2', keys[2], keys[3]);
        assert(Array.isArray(value) && value.length === 2 && value[0] === (i < 5 ? 1 : 0));
        assert(i < 5 ? value[1] === 0 : Number.isInteger(value[1]) && value[1] > 0 && value[1] <= 900);
      }
      assert(await redis('GET', keys[3]) === '5');
      // Exercise the global branch with only diagnostic counters; no real quota.
      await redis('EVAL', "redis.call('SET',KEYS[1],50,'EX',60); return 1", '1', keys[4]);
      const blocked = await redis('EVAL', lua, '2', keys[0], keys[4]);
      // keys[0] is already over the IP limit: must not spend the global quota.
      assert(blocked[0] === 0 && await redis('GET', keys[4]) === '50');
      const globallyBlocked = await redis('EVAL', lua, '2', keys[1], keys[4]);
      assert(globallyBlocked[0] === 0 && globallyBlocked[1] > 0 && await redis('GET', keys[4]) === '51');
      record('REDIS_IP_AND_GLOBAL_LIMITS', 'PASS');
    } catch { record('REDIS_CHECKS', 'FAIL'); }
    finally {
      try { await redis('DEL', ...keys); assert(await redis('EXISTS', ...keys) === 0); record('REDIS_CLEANUP', 'PASS'); }
      catch { record('REDIS_CLEANUP', 'FAIL'); }
    }
  }
  if (!['ADMIN_SOLANA_CLUSTER', 'ADMIN_SOLANA_RPC_URL', 'ADMIN_SOLANA_GENESIS_HASH', 'ADMIN_SOLANA_PROGRAM_ID'].every(key => settings[key])) {
    record('HELIUS_CONNECTED_TESTS', 'NON TESTÉ'); return results;
  }
  let id = 0;
  async function rpc(method, params = []) {
    // Closed allowlist: no sendTransaction, simulation or signing methods.
    assert(['getGenesisHash', 'getAccountInfo', 'getTransaction', 'getSignatureStatuses', 'getSlot'].includes(method));
    const requestId = ++id;
    const data = await json(env.ADMIN_SOLANA_RPC_URL, { jsonrpc: '2.0', id: requestId, method, params });
    assert(data.id === requestId && !data.error && Object.hasOwn(data, 'result')); return data.result;
  }
  try {
    assert(await rpc('getGenesisHash') === GENESIS); record('HELIUS_MAINNET_GENESIS', 'PASS');
    const program = await rpc('getAccountInfo', [PROGRAM, { commitment: 'finalized', encoding: 'base64' }]);
    assert(program?.value?.executable === true && Number.isSafeInteger(program.context?.slot));
    record('HELIUS_PROGRAM_EXECUTABLE_FINALIZED', 'PASS');
    if (!env.ADMIN_DIAGNOSTIC_TX_SIGNATURE) record('HELIUS_HISTORICAL_FINALIZED_TRANSACTION', 'NON TESTÉ');
    else {
      assert(settings.ADMIN_DIAGNOSTIC_TX_SIGNATURE);
      const tx = await rpc('getTransaction', [env.ADMIN_DIAGNOSTIC_TX_SIGNATURE,
        { commitment: 'finalized', maxSupportedTransactionVersion: 0, encoding: 'json' }]);
      assert(tx && tx.meta?.err === null && Number.isSafeInteger(tx.slot)
        && tx.transaction?.signatures?.[0] === env.ADMIN_DIAGNOSTIC_TX_SIGNATURE
        && (tx.version === undefined || tx.version === 'legacy' || tx.version === 0));
      const accountKeys = [...(tx.transaction.message.accountKeys || []), ...(tx.meta.loadedAddresses?.writable || []), ...(tx.meta.loadedAddresses?.readonly || [])];
      const instructions = [...(tx.transaction.message.instructions || []), ...(tx.meta.innerInstructions || []).flatMap(item => item.instructions || [])];
      assert(instructions.some(ix => accountKeys[ix.programIdIndex] === PROGRAM));
      const status = await rpc('getSignatureStatuses', [[env.ADMIN_DIAGNOSTIC_TX_SIGNATURE], { searchTransactionHistory: true }]);
      assert(status?.value?.[0]?.confirmationStatus === 'finalized' && status.value[0].err === null && status.value[0].slot === tx.slot);
      assert(await rpc('getSlot', [{ commitment: 'finalized' }]) >= tx.slot);
      const account = await rpc('getAccountInfo', [PROGRAM, { commitment: 'finalized', minContextSlot: tx.slot, encoding: 'base64' }]);
      assert(account?.value?.executable === true && account.context.slot >= tx.slot);
      record('HELIUS_HISTORICAL_FINALIZED_TRANSACTION', 'PASS');
    }
  } catch { record('HELIUS_CHECKS', 'FAIL'); }
  return results;
}
module.exports = { run, config };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--check-only') || args.length > 1) {
    console.log(JSON.stringify({ check: 'ARGUMENTS', status: 'FAIL' })); process.exitCode = 1;
  } else run(process.env, { checkOnly: args.includes('--check-only'), report: item => console.log(JSON.stringify(item)) })
    .then(results => { process.exitCode = results.some(item => item.status === 'FAIL') ? 1 : results.some(item => item.check.startsWith('CONFIG_') && item.status !== 'PASS') ? 2 : 0; })
    .catch(() => { console.log(JSON.stringify({ check: 'DIAGNOSTIC', status: 'FAIL' })); process.exitCode = 1; });
}
