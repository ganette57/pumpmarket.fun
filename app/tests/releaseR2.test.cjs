'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const load = require('./helpers/adminSecurityLoader.cjs');
const root = path.resolve(__dirname, '..');
function cardMarkup(file, mode, live) {
  const mod = { exports: {} };
  const mocks = {
    'next/link': props => React.createElement('a', { ...props, href: props.href }),
    'next/image': props => React.createElement('img', props),
    'lucide-react': { TrendingUp: () => null, Clock: () => null },
    './CategoryImagePlaceholder': () => null,
    '@/utils/solana': { lamportsToSol: n => n / 1e9 },
    '@/components/OddsHistoryFromTrades': () => null,
    '@/components/play/PlayOddsChart': () => null,
    '@/hooks/useInViewOnce': { useInViewOnce: () => [null, false] },
    '@/components/mode/MarketSnapshotProvider': { useMarketSnapshot: () => ({ snapshot: null, mode }) },
  };
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', compiled)(name => name in mocks ? mocks[name] : require(name), mod, mod.exports);
  return renderToStaticMarkup(React.createElement(mod.exports.default, { market: {
    id: 'market-test', question: 'Test market?', category: 'crypto', volume: 0, daysLeft: 1,
    creator: 'creator-test', yesSupply: 1, noSupply: 1, isLive: live,
  }, liveSessionId: live ? 'live-test' : null }));
}
function maxAnchorDepth(markup) {
  let depth = 0, maximum = 0;
  for (const tag of markup.matchAll(/<\/?a\b[^>]*>/g)) {
    if (tag[0].startsWith('</')) depth--; else maximum = Math.max(maximum, ++depth);
  }
  assert.equal(depth, 0);
  return maximum;
}
test('actual SSR markup contains no nested anchors in PLAY/REAL, desktop/mobile and LIVE/ordinary cards', () => {
  for (const mode of ['play', 'real']) for (const live of [false, true]) {
    const html = cardMarkup(path.join(root, 'src/components/FeaturedMarketCardFull.tsx'), mode, live);
    assert.equal(maxAnchorDepth(html), 1);
    assert.match(html, /href="\/trade\/market-test"/);
    assert.match(html, /href="\/profile\/creator-test"/);
    if (live) assert.match(html, /href="\/live\/live-test"/);
    assert.match(html, /aria-label="Test market\?"/);
  }
});
test('Flash defaults are closed; shared guard accepts only explicitly compatible cluster/operator configuration', () => {
  const config = env => load({ env })('lib/liveMicro/config.ts');
  assert.throws(() => config({}).assertLiveMicroGuards(), /disabled/);
  const dev = { ENABLE_LIVE_MICRO_MARKETS: 'true', NEXT_PUBLIC_SOLANA_CLUSTER: 'devnet',
    LIVE_MICRO_ALLOWED_CLUSTER: 'devnet', LIVE_MICRO_OPERATOR_ENABLED: 'true', LIVE_MICRO_OPERATOR_PRIVATE_KEY: 'mock-only' };
  assert.equal(config(dev).assertLiveMicroGuards().currentCluster, 'devnet');
  assert.throws(() => config({ ...dev, NEXT_PUBLIC_SOLANA_CLUSTER: 'mainnet-beta' }).assertLiveMicroGuards(), /dev-only/);
  assert.throws(() => config({ ...dev, LIVE_MICRO_OPERATOR_ENABLED: 'false' }).assertLiveMicroGuards(), /Operator is disabled/);
  assert.equal(config({ ...dev, NEXT_PUBLIC_SOLANA_CLUSTER: 'mainnet-beta', LIVE_MICRO_ALLOWED_CLUSTER: 'mainnet-beta',
    LIVE_MICRO_MARKETS_DEV_ONLY: 'false' }).assertLiveMicroGuards().currentCluster, 'mainnet-beta');
  for (const route of ['live-micro/trigger', 'flash-crypto']) {
    const source = fs.readFileSync(path.join(root, `src/app/api/admin/${route}/route.ts`), 'utf8');
    assert.match(source, /if \(!authorized\) return jsonError\("Unauthorized", 401\)/);
    assert.match(source, /assertLiveMicroGuards\(\{ requireOperator: true \}\)/);
  }
});
test('RPC 429 observer preserves responses/retries and never logs request params, keys or signatures', async () => {
  const logs = [], requests = [];
  const response = { status: 429, headers: new Headers({ 'retry-after': '2' }) };
  const original = async (...args) => { requests.push(args); return response; };
  const context = { window: { fetch: original }, location: { hostname: 'localhost', origin: 'http://localhost:3000' },
    URL, Set, console: { warn: (...args) => logs.push(args) } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'public/diagnostics/rpc-rate-limit.js'), 'utf8'), context);
  const input = 'https://devnet.helius-rpc.com/private-secret?api-key=mock-sensitive-token';
  const options = { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'getBalance', params: ['mock-sensitive-wallet'] }) };
  assert.equal(await context.window.fetch(input, options), response);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], input);
  assert.equal(requests[0][1], options);
  const logged = JSON.stringify(logs);
  assert.match(logged, /getBalance/); assert.match(logged, /devnet.helius-rpc.com/);
  assert.doesNotMatch(logged, /mock-sensitive|private-secret|api-key/);
  assert.equal(logs[0][1].retryAfterSeconds, 2);
  const source = fs.readFileSync(path.join(root, 'src/app/layout.tsx'), 'utf8');
  assert.match(source, /NODE_ENV === "development" && process.env.FUNMARKET_LOCAL_RPC_DIAGNOSTICS === "1"/);
});
test('Sports and Crypto Flash reproduce the same disabled guard before any engine call (simulated routes only)', async () => {
  const flags = load({ env: { LIVE_MICRO_AUTO_TICK_ENABLED: 'false' } })('lib/liveMicro/config.ts');
  assert.equal(flags.getLiveMicroAutoTickConfig().enabled, false);
  for (const [route, action] of [['live-micro/trigger', 'loop_status'], ['flash-crypto', 'list_campaigns']]) {
    const handler = load({ opaque: true, mocks: {
      '@/lib/admin': { isAdminRequest: async () => true, isAdminAutomationRequest: () => false },
      '@/lib/liveMicro/config': flags,
      '@/lib/liveMicro/autoTick': { ensureLiveMicroAutoTickStarted: () => {}, getLiveMicroAutoTickStatus: () => ({ started: false }) },
    } })(`app/api/admin/${route}/route.ts`);
    const res = await handler.POST(new Request(`http://localhost:3000/api/admin/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }),
    }));
    assert.equal(res.status, 500);
    assert.equal((await res.json()).error, 'Live micro-markets are disabled (ENABLE_LIVE_MICRO_MARKETS=false)');
  }
});
