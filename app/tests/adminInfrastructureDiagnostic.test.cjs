'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../scripts/admin-infrastructure-diagnostic.cjs');
const PROGRAM = 'DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ';
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const bs58 = require('bs58');
const SIGNATURE = (bs58.default || bs58).encode(Buffer.alloc(64, 7));
const env = { ADMIN_RATE_LIMIT_REDIS_REST_URL: 'https://redis.invalid', ADMIN_RATE_LIMIT_REDIS_REST_TOKEN: 'synthetic-test-only',
  ADMIN_SOLANA_CLUSTER: 'mainnet-beta', ADMIN_SOLANA_RPC_URL: 'https://mainnet.invalid/?api-key=synthetic-test-only',
  ADMIN_SOLANA_PROGRAM_ID: PROGRAM, ADMIN_SOLANA_GENESIS_HASH: GENESIS, ADMIN_DIAGNOSTIC_TX_SIGNATURE: SIGNATURE };
function fixture(options = {}) {
  let time = 0; const db = new Map(), commands = [], methods = [];
  const get = key => { const item = db.get(key); if (item && item.end <= time) db.delete(key); return db.get(key); };
  const inc = key => { let item = get(key); if (!item) { item = { n: 0, end: Infinity }; db.set(key, item); } return ++item.n; };
  const ttl = key => Math.ceil((get(key).end - time) / 1000);
  const response = value => ({ ok: true, json: async () => value });
  async function fetch(url, init) {
    assert.equal(init.redirect, 'error'); const body = JSON.parse(init.body);
    if (Array.isArray(body)) {
      commands.push(body); const [cmd, ...args] = body;
      if (options.redisDown) throw new Error('synthetic-test-only must never be emitted');
      if (options.cleanupDown && cmd === 'DEL') throw new Error('synthetic-test-only');
      let result;
      if (cmd === 'PING') result = 'PONG';
      else if (cmd === 'DEL') { result = 0; for (const key of args) if (db.delete(key)) result++; }
      else if (cmd === 'EXISTS') result = args.filter(key => get(key)).length;
      else if (cmd === 'GET') result = String(get(args[0]).n);
      else if (cmd === 'TTL') result = ttl(args[0]);
      else if (cmd === 'EVAL') {
        const [lua, count, ...rest] = args; const keys = rest.slice(0, Number(count));
        if (lua.includes("'NX'")) {
          const duration = Number(rest[Number(count)]);
          if (!get(keys[0])) db.set(keys[0], { n: 0, end: time + duration * 1000 });
          result = inc(keys[0]);
        } else if (lua.includes('KEYS[1],50')) { db.set(keys[0], { n: 50, end: time + 60000 }); result = 1; }
        else {
          const ip = inc(keys[0]); if (ip === 1) get(keys[0]).end = time + 900000;
          if (ip > 5) result = [0, ttl(keys[0])];
          else { const global = inc(keys[1]); if (global === 1) get(keys[1]).end = time + 900000; result = global > 50 ? [0, ttl(keys[1])] : [1, 0]; }
        }
      } else assert.fail('Unexpected Redis command');
      const keys = cmd === 'EVAL' ? args.slice(2, 2 + Number(args[1])) : ['PING'].includes(cmd) ? [] : args;
      for (const key of keys) assert.match(key, /^admin-security-diagnostic:\{[0-9a-f-]+\}:[a-z-]+$/);
      return response({ result });
    }
    methods.push(body.method); let result;
    if (body.method === 'getGenesisHash') result = options.wrongGenesis ? 'wrong' : GENESIS;
    else if (body.method === 'getAccountInfo') result = { context: { slot: 100 }, value: { executable: !options.notExecutable } };
    else if (body.method === 'getTransaction') {
      assert.equal(body.params[1].commitment, 'finalized'); assert.equal(body.params[1].maxSupportedTransactionVersion, 0);
      result = options.missingTx ? null : { slot: 90, version: 0, meta: { err: null }, transaction: { signatures: [SIGNATURE], message: { accountKeys: [PROGRAM], instructions: [{ programIdIndex: 0 }] } } };
    } else if (body.method === 'getSignatureStatuses') result = { value: [{ slot: 90, err: null, confirmationStatus: options.unfinalized ? 'confirmed' : 'finalized' }] };
    else if (body.method === 'getSlot') result = 100;
    else assert.fail('Non-read-only RPC method');
    return response({ jsonrpc: '2.0', id: body.id, result });
  }
  return { fetch, sleep: async ms => { time += ms; }, db, commands, methods };
}
test('isolated Redis atomicity/TTL/limits/cleanup and read-only finalized mainnet RPC', async () => {
  const mock = fixture(); const result = await run(env, mock);
  assert(result.every(item => item.status === 'PASS')); assert.equal(mock.db.size, 0);
  assert(result.some(item => item.check === 'REDIS_CLEANUP'));
  assert(!JSON.stringify(result).includes('synthetic-test-only'));
});
test('missing configuration/check-only never connects; historical signature is optional', async () => {
  const deny = async () => assert.fail('No network allowed');
  assert((await run({}, { fetch: deny })).every(item => item.status === 'NON TESTÉ'));
  assert((await run(env, { fetch: deny, checkOnly: true })).every(item => item.status === 'PASS'));
  const result = await run({ ...env, ADMIN_DIAGNOSTIC_TX_SIGNATURE: undefined }, fixture());
  assert(result.some(item => item.check === 'HELIUS_HISTORICAL_FINALIZED_TRANSACTION' && item.status === 'NON TESTÉ'));
});
test('genesis, executable state, unavailable history and non-finalized evidence fail closed', async () => {
  for (const option of ['wrongGenesis', 'notExecutable', 'missingTx', 'unfinalized']) {
    const mock = fixture({ [option]: true }); const result = await run(env, mock);
    assert(result.some(item => item.check === 'HELIUS_CHECKS' && item.status === 'FAIL'));
    if (option === 'wrongGenesis') assert.deepEqual(mock.methods, ['getGenesisHash']);
    assert.equal(mock.db.size, 0);
  }
});
test('transport and cleanup errors are redacted; cleanup attempted on failure', async () => {
  for (const option of ['redisDown', 'cleanupDown']) {
    const mock = fixture({ [option]: true }); const result = await run(env, mock);
    assert(result.some(item => item.status === 'FAIL'));
    assert(mock.commands.some(item => item[0] === 'DEL'));
    assert(!JSON.stringify(result).includes('synthetic-test-only'));
  }
});
test('partial concurrent failure drains all writes before deleting diagnostic keys', async () => {
  const mock = fixture(); let index = 0;
  const fetch = async (url, init) => {
    const command = JSON.parse(init.body);
    if (Array.isArray(command) && command[0] === 'EVAL' && command[1].includes("'NX'")) {
      if (++index === 1) throw new Error('synthetic-test-only');
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    return mock.fetch(url, init);
  };
  const result = await run(env, { ...mock, fetch });
  assert(result.some(item => item.check === 'REDIS_CHECKS' && item.status === 'FAIL'));
  assert(result.some(item => item.check === 'REDIS_CLEANUP' && item.status === 'PASS'));
  assert.equal(mock.db.size, 0);
});
test('disabled TLS validation prevents all network requests', async () => {
  const result = await run({ ...env, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, { fetch: async () => assert.fail('No network') });
  assert(result.some(item => item.check === 'TLS_RUNTIME' && item.status === 'FAIL'));
});
