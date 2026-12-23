'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loader = require('./helpers/adminSecurityLoader.cjs');
test('Next15 layout awaits cookies without replacing providers, design or font', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/app/layout.tsx'), 'utf8');
  assert.match(source, /export default async function RootLayout/);
  assert.match(source, /\(await cookies\(\)\)\.get\(FM_MODE_COOKIE\)/);
  for (const provider of ['PrivyAppProvider', 'WalletContextProvider', 'FunMarketWalletProvider', 'FinancialReferralProvider', 'PlaySessionProvider']) assert(source.includes(provider));
  assert.match(source, /Inter\(\{ subsets: \["latin"\] \}\)/);
});
test('Admin navigation middleware is beside src/app, not in the ignored root location', () => {
  assert(fs.existsSync(path.join(__dirname, '../src/middleware.ts')));
  assert(!fs.existsSync(path.join(__dirname, '../middleware.ts')));
  const source = fs.readFileSync(path.join(__dirname, '../src/middleware.ts'), 'utf8');
  assert(source.includes('/admin/:path*'));
  assert(source.includes('NextResponse.redirect'));
});
test('Next15 financial capture awaits promised params and retains secure cookie/redirect contract', async () => {
  const calls = [];
  const route = loader({ mocks: {
    '@/lib/referralFinancial/attribution/database': { attributionCommand: async (action, input) => {
      calls.push({ action, input }); return { reused: false, expires_at: '2099-01-01T00:00:00Z' };
    } },
    '@/lib/referralFinancial/attribution/security': {
      AttributionError: class extends Error {}, requireFinancialHost: () => {},
      financialOrigin: () => 'https://migration.example.test', financialEnvironment: () => 'migration-test',
      financialInviteCookieOptions: () => ({ name: '__Host-fm-financial-invite', secure: true, httpOnly: true, sameSite: 'lax', path: '/' }),
      INVITE_TTL_SECONDS: 60, inviteCookie: () => null, randomToken: () => 'synthetic-token',
      tokenHash: () => 'synthetic-hash', validFinancialCode: value => value === 'a'.repeat(32),
    },
  } })('app/r/[code]/route.ts');
  const response = await route.GET(new Request('https://migration.example.test/r/'+ 'a'.repeat(32)), { params: Promise.resolve({ code: 'a'.repeat(32) }) });
  assert.equal(response.status, 303); assert.equal(response.headers.get('location'), 'https://migration.example.test/referrals');
  assert.match(response.headers.get('set-cookie'), /HttpOnly/); assert.match(response.headers.get('set-cookie'), /Secure/);
  assert.equal(calls[0].input.code, 'a'.repeat(32)); assert.equal(calls[0].action, 'capture');
});
test('Live host endpoints await their route context without changing signature or host checks', async () => {
  for (const endpoint of ['market', 'queue', 'status']) {
    const source = fs.readFileSync(path.join(__dirname, `../src/app/api/live-sessions/[id]/${endpoint}/route.ts`), 'utf8');
    assert.match(source, /params: Promise<\{ id: string \}>/);
    assert.match(source, /const sessionId = \(await params\)\.id/);
    assert.match(source, /nacl\.sign\.detached\.verify/);
    assert(source.includes('host_wallet'));
  }
});
