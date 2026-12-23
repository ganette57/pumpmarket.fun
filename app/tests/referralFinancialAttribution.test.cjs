const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const nacl = require('tweetnacl');
const bs58Module = require('bs58');
const bs58 = bs58Module.default || bs58Module;
const app = path.resolve(__dirname, '..');
const journeyEnv = { REFERRAL_ATTRIBUTION_ORIGIN: 'https://funmarket.app', REFERRAL_ATTRIBUTION_UI_ENABLED: 'true', REFERRAL_ATTRIBUTION_CLUSTER: 'devnet' };
const savedJourneyEnv = Object.fromEntries(Object.keys(journeyEnv).map(key => [key, process.env[key]]));
Object.assign(process.env, journeyEnv);
process.on('exit', () => { for (const [key,value] of Object.entries(savedJourneyEnv)) { if (value === undefined) delete process.env[key]; else process.env[key]=value; } });
function load(relative, mocks = {}, cache = new Map()) {
  const file = path.resolve(app, relative);
  if (mocks[file]) return mocks[file];
  if (cache.has(file)) return cache.get(file);
  const module = { exports: {} }; cache.set(file, module.exports);
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const requireLocal = (name) => {
    if (name === 'server-only') return {};
    if (name.startsWith('.') || name.startsWith('@/')) {
      const resolved = name.startsWith('@/') ? path.join(app, 'src', name.slice(2)) : path.resolve(path.dirname(file), name);
      return load(fs.existsSync(resolved) ? resolved : `${resolved}.ts`, mocks, cache);
    }
    return require(name);
  };
  new Function('exports','require','module',source)(module.exports, requireLocal, module);
  cache.set(file, module.exports); return module.exports;
}
const prefix = 'src/lib/referralFinancial/attribution/';
const security = load(`${prefix}security.ts`);
const boundary = load(`${prefix}boundary.ts`);
const key = nacl.sign.keyPair();
const other = nacl.sign.keyPair();
const wallet = bs58.encode(key.publicKey);
const now = new Date('2026-10-18T12:00:00Z');
const challenge = { id: '00000000-0000-4000-8000-000000000001', did: 'did:privy:trusted', wallet,
  nonce: security.randomToken(), domain: security.financialOrigin(), environment: 'test',
  expires_at: '2026-10-18T12:05:00Z', consumed_at: null };
const sign = (value, secret = key.secretKey) => bs58.encode(nacl.sign.detached(
  new TextEncoder().encode(security.walletChallengeMessage(value)), secret));

(async () => {
  assert.equal(security.randomCode().length, 32);
  assert.notEqual(security.randomCode(), security.randomCode());
  assert.equal(security.validFinancialCode('FUNABC123'), false);
  assert.equal(security.validFinancialCode('https://evil.invalid'), false);
  assert.equal(security.validFinancialCode('a'.repeat(32)), true);
  assert.throws(() => security.canonicalWallet('forged-wallet'), /wallet/);
  assert.equal(security.canonicalWallet(wallet), wallet);
  assert.equal(security.verifyChallenge(challenge, sign(challenge), challenge.did, 'test', now), true);
  assert.equal(security.verifyChallenge(challenge, sign(challenge, other.secretKey), challenge.did, 'test', now), false);
  assert.equal(security.verifyChallenge(challenge, sign(challenge), 'did:privy:attacker', 'test', now), false);
  assert.equal(security.verifyChallenge(challenge, sign(challenge), challenge.did, 'production', now), false);
  assert.equal(security.verifyChallenge({ ...challenge, domain: 'https://evil.invalid' }, sign(challenge), challenge.did, 'test', now), false);
  assert.equal(security.verifyChallenge(challenge, sign(challenge), challenge.did, 'test', new Date(challenge.expires_at)), false);
  assert.equal(security.verifyChallenge({ ...challenge, consumed_at: now.toISOString() }, sign(challenge), challenge.did, 'test', now), false);
  assert.equal(security.verifyChallenge({ ...challenge, wallet: bs58.encode(other.publicKey) }, sign(challenge), challenge.did, 'test', now), false);
  assert.equal(security.verifyChallenge({ ...challenge, nonce: security.randomToken() }, sign(challenge), challenge.did, 'test', now), false);

  const calls = [];
  const rpc = { getGenesisHash: async () => { calls.push('genesis'); return 'test-genesis'; },
    getSlot: async (commitment) => { calls.push(commitment); return commitment === 'processed' ? 250 : 220; },
    getBlockTime: async () => Math.floor(Date.now()/1000) };
  const observation = await boundary.observeBoundary(rpc, 'test-genesis');
  assert.deepEqual(calls, ['genesis','processed','finalized']);
  assert.equal(boundary.boundaryCanOpen(null, observation), false);
  assert.equal(boundary.boundaryCanOpen(220n, observation), false);
  assert.equal(boundary.boundaryCanOpen(219n, observation), true);
  await assert.rejects(() => boundary.observeBoundary(rpc, 'other-genesis'), /cluster mismatch/);
  await assert.rejects(() => boundary.observeBoundary(rpc, ''), /genesis/);
  await assert.rejects(() => boundary.observeBoundary({ ...rpc, getSlot: async () => Number.MAX_SAFE_INTEGER + 1 }, 'test-genesis'), /Unsafe/);
  await assert.rejects(() => boundary.observeBoundary({ ...rpc, getSlot: async () => { throw new Error('RPC unavailable'); } }, 'test-genesis'), /RPC unavailable/);
  await assert.rejects(() => boundary.observeBoundary({ ...rpc, getBlockTime: async () => 0 }, 'test-genesis'), /stale/);
  await assert.rejects(() => boundary.observeBoundary({ ...rpc, getBlockTime: async () => null }, 'test-genesis'), /stale/);

  const databaseFile = path.join(app,prefix,'database.ts');
  const privyFile = path.join(app,'src/lib/privyServer.ts');
  const boundaryFile = path.join(app,prefix,'boundary.ts');
  const commands = [];
  let backendResponse = {};
  class PrivyAuthError extends Error { constructor(message) { super(message); this.status=401; } }
  const mocks = {
    [databaseFile]: { attributionCommand: async (action,input) => { commands.push({ action,input }); return backendResponse; } },
    [privyFile]: { PrivyAuthError, readBearerToken: (request) => request.headers.get('authorization')?.replace(/^Bearer /,'') || null,
      verifyPrivyToken: async (token) => {
        if (token !== 'valid-token') throw new PrivyAuthError('Invalid Privy token');
        return { userId: challenge.did, embeddedSolanaAddress: wallet };
      } },
    [boundaryFile]: { ...boundary, clusterBoundaryRpc: () => ({ rpc, genesis: 'test-genesis' }) },
  };
  const service = load(`${prefix}service.ts`,mocks);
  const originalEnvironment = process.env.REFERRAL_ATTRIBUTION_ENVIRONMENT;
  process.env.REFERRAL_ATTRIBUTION_ENVIRONMENT = 'test';
  const request = (body = {}, headers = {}) => new Request('https://funmarket.app/api/referral-financial/enroll', {
    method:'POST',headers:{ authorization:'Bearer valid-token', origin:'https://funmarket.app', ...headers },body:JSON.stringify(body) });
  try {
    backendResponse = { hasReferrer:false };
    await service.enrollFinancialIdentity(request({ did:'did:privy:forged', wallet:bs58.encode(other.publicKey), referrer:'forged' }));
    assert.equal(commands.at(-1).input.did, challenge.did);
    assert.equal(commands.at(-1).input.wallet, wallet);
    assert.equal(commands.at(-1).input.capture_hash, null);
    assert.equal('referrer' in commands.at(-1).input, false);
    const inviteToken = security.randomToken();
    await service.enrollFinancialIdentity(request({}, { cookie:`${security.FINANCIAL_INVITE_COOKIE}=${inviteToken}` }));
    assert.equal(commands.at(-1).input.capture_hash,security.tokenHash(inviteToken));
    await assert.rejects(() => service.enrollFinancialIdentity(request({}, { authorization:'Bearer forged-token' })), /Invalid Privy/);
    backendResponse = challenge;
    const issued = await service.issueFinancialChallenge(request(),wallet);
    assert.equal(issued.message, security.walletChallengeMessage(challenge));
    // Service uses the stored challenge and verified DID, never a caller-supplied message.
    const liveChallenge = { ...challenge, expires_at: new Date(Date.now()+60_000).toISOString() };
    backendResponse = liveChallenge;
    await service.verifyFinancialChallenge(request(), challenge.id, sign(liveChallenge));
    assert.equal(commands.at(-1).action,'prove_wallet');
    const before = commands.length;
    await assert.rejects(() => service.verifyFinancialChallenge(request(), challenge.id, sign(liveChallenge,other.secretKey)), /Invalid or expired/);
    assert.equal(commands.slice(before).some((command) => command.action === 'prove_wallet'),false);
    backendResponse = { ...liveChallenge, consumed_at:now.toISOString() };
    await assert.rejects(() => service.verifyFinancialChallenge(request(), challenge.id, sign(liveChallenge)), /Invalid or expired/);
    backendResponse = { id:'eligibility',state:'pending',observed_head:null };
    await service.establishEligibility(request(),wallet,'devnet');
    assert.deepEqual(commands.slice(-2).map((command) => command.action),['prepare_eligibility','observe_head']);
    backendResponse = { id:'eligibility',state:'pending',observed_head:'250' };
    const notReady = await service.establishEligibility(request(),wallet,'devnet');
    assert.equal(notReady.retryable,true);
    assert.equal(commands.at(-1).action,'prepare_eligibility');
    backendResponse = { id:'eligibility',state:'ready',observed_head:'200',genesis:'test-genesis' };
    await service.establishEligibility(request(),wallet,'devnet');
    assert.equal(commands.at(-1).action,'open_eligibility','ready rows must revalidate their stored genesis in SQL');
    backendResponse = { id:'eligibility',state:'ready',observed_head:'200',genesis:'stale-genesis' };
    await assert.rejects(() => service.establishEligibility(request(),wallet,'devnet'), /eligibility genesis mismatch/);
    assert.equal(commands.at(-1).action,'prepare_eligibility');
    await assert.rejects(() => service.establishEligibility(request(),wallet,'play'), /Invalid financial cluster/);
    await service.revokeFinancialWallet(request(),wallet);
    assert.equal(commands.at(-1).action,'revoke_wallet');

    const http = load(`${prefix}http.ts`,mocks);
    const response = await http.financialPost(request({}, { origin:'https://evil.invalid' }),async () => { throw new Error('must not execute'); });
    assert.equal(response.status,403);
    const tooLarge = await http.financialPost(request({ data:'x'.repeat(5000) }),async () => ({}));
    assert.equal(tooLarge.status,413);

    const route = load('src/app/r/[code]/route.ts',mocks);
    assert.equal((await route.GET(new Request('https://funmarket.app/r/FUN123'),{params:{code:'FUN123'}})).status,404);
    backendResponse = { reused:false, expires_at:new Date(Date.now()+security.INVITE_TTL_SECONDS*1000).toISOString() };
    assert.equal((await route.GET(new Request('https://evil.invalid/r/'+'a'.repeat(32)),{params:{code:'a'.repeat(32)}})).status,403);
    const capture = await route.GET(new Request('https://funmarket.app/r/'+'a'.repeat(32)+'?redirect=https://evil.invalid'),{params:{code:'a'.repeat(32)}});
    assert.equal(capture.headers.get('location'),'https://funmarket.app/referrals');
    const cookie = capture.headers.get('set-cookie');
    for (const flag of ['HttpOnly','Secure','SameSite=lax','Max-Age=2592000','Path=/']) assert.ok(cookie.includes(flag),flag);
    backendResponse = { reused:true, expires_at:new Date().toISOString() };
    const firstTouch = await route.GET(new Request('https://funmarket.app/r/'+'b'.repeat(32),{
      headers:{cookie:`${security.FINANCIAL_INVITE_COOKIE}=${inviteToken}`} }),{params:{code:'b'.repeat(32)}});
    assert.equal(firstTouch.headers.get('set-cookie'),null);
    assert.equal(commands.at(-1).input.existing_hash,security.tokenHash(inviteToken));
  } finally {
    if (originalEnvironment === undefined) delete process.env.REFERRAL_ATTRIBUTION_ENVIRONMENT;
    else process.env.REFERRAL_ATTRIBUTION_ENVIRONMENT=originalEnvironment;
  }

  const migration = fs.readFileSync(path.join(app,'supabase/migrations/20261018_referral_identity_attribution.sql'),'utf8');
  assert.ok(migration.includes('begin;') && migration.trimEnd().endsWith('commit;'));
  for (const forbidden of ['public.referrals','public.fun_points','public.play_','fp_record_referral']) assert.equal(migration.includes(forbidden),false,forbidden);
  for (const file of ['service.ts','database.ts','security.ts']) {
    const source=fs.readFileSync(path.join(app,prefix,file),'utf8');
    assert.equal(source.includes('.from("referrals")'),false);
    assert.equal(source.includes('fp_record_referral'),false);
  }
  assert.ok(migration.includes('referral_commission_attribution_guard before insert or update'));
  assert.ok(migration.includes('revoke all on public.referral_commissions from public, anon, authenticated, service_role'));
  assert.ok(migration.includes('new.trade_slot > e.eligible_after_slot'));
  console.log('PASS: financial attribution crypto, trusted identity inputs, invite HTTP behavior, boundaries, revocation API and isolation (database semantics covered by rollback SQL suite)');
})().catch((error) => { console.error(error); process.exitCode=1; });
