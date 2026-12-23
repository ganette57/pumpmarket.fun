// Isolated mocks only: no network, database or persistent environment changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const app = path.resolve(__dirname, '..');
function loader(mocks = {}, clock = performance) {
  const cache = new Map();
  function load(relative) {
    const file = path.isAbsolute(relative) ? relative : path.resolve(app, relative);
    if (mocks[file]) return mocks[file];
    if (cache.has(file)) return cache.get(file);
    if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file,'utf8'));
    const module = { exports:{} }; cache.set(file,module.exports);
    const js = ts.transpileModule(fs.readFileSync(file,'utf8'), {
      compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true},
    }).outputText;
    const localRequire = name => {
      if (name === 'server-only') return {};
      if (mocks[name]) return mocks[name];
      if (name.startsWith('.') || name.startsWith('@/')) {
        const target = name.startsWith('@/') ? path.join(app,'src',name.slice(2)) : path.resolve(path.dirname(file),name);
        return load(fs.existsSync(target) ? target : `${target}.ts`);
      }
      return require(name);
    };
    new Function('exports','require','module','performance',js)(module.exports,localRequire,module,clock);
    cache.set(file,module.exports); return module.exports;
  }
  return load;
}
const networkFile = 'src/lib/referralFinancial/network.ts';
const configFile = 'src/lib/referralFinancial/indexer/config.ts';
const environment = {
  REFERRAL_SOLANA_GENESIS_DEVNET:'test-devnet', REFERRAL_SOLANA_GENESIS_MAINNET:'test-mainnet',
  REFERRAL_SOLANA_RPC_DEVNET:'http://127.0.0.1:1/devnet', REFERRAL_SOLANA_RPC_MAINNET:'http://127.0.0.1:1/mainnet',
  REFERRAL_INDEXER_MODE:'DRY_RUN', REFERRAL_WEBHOOK_SECRET:'test-secret', REFERRAL_RECONCILE_SECRET:'test-secret',
};
const saved = Object.fromEntries(Object.keys(environment).map(key => [key,process.env[key]]));
let cases = 0;
(async () => {
  Object.assign(process.env,environment);
  let now = 0, calls = 0, actual = 'test-devnet';
  const net = loader({}, {now:() => now})(networkFile);
  const rpc = { getGenesisHash:async () => { calls++; return actual; } };
  await Promise.all(Array.from({length:20},() => net.assertFinancialNetwork(rpc,'devnet')));
  assert.equal(calls,1);
  now = 15_001; actual = 'wrong';
  await assert.rejects(net.assertFinancialNetwork(rpc,'devnet'), /cluster mismatch/);
  actual = 'test-devnet'; await net.assertFinancialNetwork(rpc,'devnet');
  assert.equal(calls,3, 'failed validation must not be cached');
  process.env.REFERRAL_SOLANA_GENESIS_DEVNET = 'changed-pin';
  await assert.rejects(net.assertFinancialNetwork(rpc,'devnet'), /cluster mismatch/);
  delete process.env.REFERRAL_SOLANA_GENESIS_DEVNET;
  await assert.rejects(async () => net.assertFinancialNetwork(rpc,'devnet'), /Missing expected/);
  process.env.REFERRAL_SOLANA_GENESIS_DEVNET = 'test-devnet';
  actual = 'test-mainnet'; await net.assertFinancialNetwork(rpc,'mainnet-beta');
  const separate = {getGenesisHash:async () => 'wrong'};
  await assert.rejects(net.assertFinancialNetwork(separate,'mainnet-beta'), /cluster mismatch/);
  cases++;
  console.log('PASS: genesis cache expiry, concurrent deduplication, pin changes, failure eviction and client/cluster isolation');

  // Test low-level RPC readers too, not just the orchestration service.
  const lowLoad = loader();
  const solana = lowLoad('src/lib/referralFinancial/indexer/solana.ts');
  const integerTx={slot:1,blockTime:1,transaction:{message:{staticAccountKeys:[]}},
    meta:{fee:Number.MAX_SAFE_INTEGER+1,preBalances:[],postBalances:[]}};
  assert.throws(()=>solana.normalizeFinalizedTransaction('signature','program',integerTx,'test-devnet'),/Unsafe or incomplete/);
  assert.throws(()=>solana.normalizeFinalizedTransaction('signature','program',{...integerTx,meta:{fee:1,preBalances:[1],postBalances:[]}},'test-devnet'),/Unsafe or incomplete/);
  let transactionReads = 0, accountReads = 0;
  const wrong = {getGenesisHash:async () => 'wrong',
    getTransaction:async () => {transactionReads++; return null;},
    getAccountInfoAndContext:async () => {accountReads++; return {value:null};}};
  await assert.rejects(solana.fetchFinalizedTransaction(wrong,'signature','program','devnet'), /cluster mismatch/);
  await assert.rejects(solana.fetchMarketSnapshot(wrong,'1'.repeat(32),'program',1n,'devnet'), /cluster mismatch/);
  assert.equal(transactionReads+accountReads,0);
  const correct = {...wrong,getGenesisHash:async () => 'test-devnet'};
  await assert.rejects(solana.fetchFinalizedTransaction(correct,'signature','program','devnet'), /temporarily unavailable/);
  assert.equal(await solana.fetchMarketSnapshot(correct,'1'.repeat(32),'program',1n,'devnet'),null);
  assert.equal(transactionReads,1); assert.equal(accountReads,1);
  cases++;
  console.log('PASS: transaction/account readers validate network before any evidence read');

  function scenario(cluster, actualGenesis, eligibilityGenesis = `test-${cluster === 'devnet' ? 'devnet' : 'mainnet'}`, extra = {}) {
    const state = {transactionReads:0,accountReads:0,financialWrites:0,queueWrites:0,claims:0};
    const genesis = `test-${cluster === 'devnet' ? 'devnet' : 'mainnet'}`;
    let reportedGenesis = actualGenesis, tick = 0;
    class Connection {
      async getGenesisHash() {return reportedGenesis;}
    }
    let config;
    const serviceMocks = {
      '@solana/web3.js':{Connection},
      [path.join(app,'src/lib/supabaseServer.ts')]: {supabaseServer:() => ({
        from:table => table === 'referral_financial_settings'
          ? {select:() => ({eq:() => ({single:async () => ({data:{commissions_enabled:true,activation_at:'2026-01-01',activation_slot:'1',commission_bps:3000},error:null})})})}
          : {upsert:async () => {state.queueWrites++; return {error:null};},
            update:() => ({eq:() => ({eq:async () => ({error:null})})})},
        rpc:(name) => {
          if (name === 'referral_resolve_financial_attribution') return {maybeSingle:async () => {
            if(extra.flipBeforeWrite) {reportedGenesis='wrong';tick=15_001;}
            return {data:{
            referred_did:'did:privy:trader',referrer_did:'did:privy:referrer',eligibility_id:'eligibility',
            referred_wallet:'trader',referrer_wallet:'referrer',verified_at:'2026-01-02',verified_slot:'2',eligibility_genesis:eligibilityGenesis,
          },error:null};}};
          if (name === 'referral_claim_indexer_transactions') {state.claims++; return Promise.resolve({data:[{signature:'s'.repeat(88),slot:'10'}],error:null});}
          if (name === 'referral_advance_indexer_checkpoint') return Promise.resolve({data:true,error:null});
          state.financialWrites++; return Promise.resolve({error:null});
        },
      })},
      [path.join(app,'src/lib/referralFinancial/indexer/solana.ts')]:{
        transactionEvidenceRpc:()=>null,
        fetchFinalizedTransaction:async () => {state.transactionReads++;
          const creator = [...config.REFERRAL_OFFICIAL_CREATORS][0];
          if (extra.event === 'claim') return {genesisHash:genesis,signature:'s'.repeat(88),slot:10n,finalizedAt:new Date('2026-10-18'),
            commitment:'finalized',error:null,invokedProgramIds:[config.REFERRAL_PROGRAM_IDS[cluster]],signers:new Set([creator]),
            feePayer:creator,feeLamports:0n,lamportDeltas:new Map([['market',-100n],[creator,100n]]),
            topLevelInstructions:[{programId:config.REFERRAL_PROGRAM_IDS[cluster],accounts:['market',creator],dataHex:'00177dea9c768659'}],
            events:[{kind:'creator_fees_claimed',market:'market',creator,amountLamports:100n}]};
          if (extra.event === 'cancel') return {genesisHash:genesis,signature:'s'.repeat(88),slot:10n,finalizedAt:new Date('2026-10-18'),
            commitment:'finalized',error:null,invokedProgramIds:[config.REFERRAL_PROGRAM_IDS[cluster]],signers:new Set(),feePayer:'trader',feeLamports:0n,
            lamportDeltas:new Map(),topLevelInstructions:[],events:[{kind:'cancelled',market:'market'}]};
          return {
          genesisHash:genesis,signature:'s'.repeat(88),slot:10n,finalizedAt:new Date('2026-10-18'),commitment:'finalized',error:null,
          invokedProgramIds:[config.REFERRAL_PROGRAM_IDS[cluster]],signers:new Set(['trader']),feePayer:'trader',feeLamports:0n,
          topLevelInstructions:[],lamportDeltas:new Map([[config.REFERRAL_PLATFORM_WALLETS[cluster],100n]]),
          events:[{kind:'trade',market:'market',trader:'trader',isBuy:extra.isBuy !== false,amountLamports:10000n,platformFeeLamports:100n,creatorFeeLamports:200n}],
        };},
        fetchMarketSnapshot:async () => {state.accountReads++;
          if(extra.flipBeforeWrite && extra.event) {reportedGenesis='wrong';tick=15_001;}
          return {genesisHash:genesis,address:'market',ownerProgramId:config.REFERRAL_PROGRAM_IDS[cluster],
          creator:extra.event === 'claim' ? [...config.REFERRAL_OFFICIAL_CREATORS][0] : 'user-created',
          status:extra.event === 'claim' ? 'finalized' : extra.event === 'cancel' ? 'cancelled' : 'open',
          resolved:extra.event === 'claim',cancelled:extra.event === 'cancel'};},
      },
    };
    if(extra.enabled) serviceMocks[path.join(app,configFile)] = {...loader()(configFile),referralIndexerMode:() => 'ENABLED'};
    const load = loader(serviceMocks,{now:() => tick}); config = load(configFile);
    return {load,state};
  }
  for (const event of [undefined,'claim','cancel']) {
    const good = scenario('devnet','test-devnet','test-devnet',{enabled:true,event});
    await good.load('src/lib/referralFinancial/indexer/service.ts').processReferralSignature('devnet','s'.repeat(88));
    assert.equal(good.state.financialWrites,1,'mock-only write callback should be exercised');
    const changed = scenario('devnet','test-devnet','test-devnet',{enabled:true,event,flipBeforeWrite:true});
    await assert.rejects(changed.load('src/lib/referralFinancial/indexer/service.ts').processReferralSignature('devnet','s'.repeat(88)), /cluster mismatch/);
    assert.equal(changed.state.financialWrites,0);
    cases++;
  }
  for (const cluster of ['devnet','mainnet-beta']) {
    for (const isBuy of [true,false]) {
      const valid = `test-${cluster === 'devnet' ? 'devnet' : 'mainnet'}`;
      const good = scenario(cluster,valid,valid,{isBuy});
      const result = await good.load('src/lib/referralFinancial/indexer/service.ts').processReferralSignature(cluster,'s'.repeat(88));
      assert.equal(result.status,'processed'); assert.equal(result.writes.length,1);
      assert.equal(result.writes[0].commissionLamports,30n);
      assert.equal(good.state.financialWrites,0);
      const bad = scenario(cluster,'wrong');
      await assert.rejects(bad.load('src/lib/referralFinancial/indexer/service.ts').processReferralSignature(cluster,'s'.repeat(88)), /cluster mismatch/);
      assert.equal(bad.state.transactionReads+bad.state.accountReads+bad.state.financialWrites,0);
      const stale = scenario(cluster,valid,'stale');
      await assert.rejects(stale.load('src/lib/referralFinancial/indexer/service.ts').processReferralSignature(cluster,'s'.repeat(88)), /eligibility genesis mismatch/);
      assert.equal(stale.state.financialWrites,0);
      cases++;
    }
    for (const route of ['webhook','reconcile']) {
      const request = () => new Request(`https://funmarket.app/api/referral-financial/${route}`,{method:'POST',
        headers:{'x-referral-webhook-secret':'test-secret','x-referral-cluster':cluster,authorization:'Bearer test-secret'},
        body:JSON.stringify(route === 'webhook' ? [{signature:'s'.repeat(88)}] : {cluster})});
      const bad = scenario(cluster,'wrong');
      await assert.rejects(bad.load(`src/app/api/referral-financial/${route}/route.ts`).POST(request()), /cluster mismatch/);
      assert.equal(bad.state.queueWrites+bad.state.claims+bad.state.transactionReads+bad.state.financialWrites,0);
      const good = scenario(cluster,`test-${cluster === 'devnet' ? 'devnet' : 'mainnet'}`);
      const response = await good.load(`src/app/api/referral-financial/${route}/route.ts`).POST(request());
      assert.equal(response.status,route === 'webhook' ? 202 : 200);
      assert.equal(good.state.financialWrites,0);
      cases++;
    }
  }
  const missing = scenario('devnet','test-devnet');
  delete process.env.REFERRAL_SOLANA_GENESIS_DEVNET;
  await assert.rejects(missing.load('src/lib/referralFinancial/indexer/service.ts').processReferralSignature('devnet','s'.repeat(88)), /Missing expected/);
  assert.equal(missing.state.transactionReads+missing.state.financialWrites,0);
  process.env.REFERRAL_SOLANA_GENESIS_DEVNET='test-devnet';
  process.env.REFERRAL_INDEXER_MODE='DISABLED';
  assert.equal((await missing.load('src/lib/referralFinancial/indexer/service.ts').processReferralSignature('devnet','s'.repeat(88))).status,'disabled');
  assert.equal(missing.state.transactionReads,0);
  cases++;
  console.log(`PASS: ${cases} network regression groups: devnet/mainnet BUY/SELL, stale eligibility, webhook, reconciliation, missing pins, DRY_RUN and DISABLED`);
})().catch(error => {console.error(error);process.exitCode=1;}).finally(() => {
  for (const [key,value] of Object.entries(saved)) {if (value === undefined) delete process.env[key]; else process.env[key]=value;}
});
