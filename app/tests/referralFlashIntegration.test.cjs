'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),crypto=require('node:crypto');
const load=require('./helpers/adminSecurityLoader.cjs'),root=path.resolve(__dirname,'../..');
function privateModule(file,exports,mocks={}) {
  const mod={exports:{}};
  const source=fs.readFileSync(path.join(root,'app/src',file),'utf8')+'\nexport { '+exports.join(',')+' };';
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  const forbidden=new Proxy({},{get:(_,name)=>()=>{throw Error('Forbidden side effect '+String(name));}});
  new Function('require','module','exports','process','fetch',compiled)(name=>mocks[name]||forbidden,mod,mod.exports,{env:{}},()=>{throw Error('Network forbidden');});
  return mod.exports;
}
test('Sports: pre-kickoff/finished fixtures cannot create a LIVE micro; lock/end boundary and goal evidence preserved',async()=>{
  let status='scheduled',writes=0;
  const engine=privateModule('lib/liveMicro/engine.ts',['hasWindowEnded','detectGoalIncreaseFromStart','hasPendingYes'],{
    '@/lib/liveMicro/config':load()('lib/liveMicro/config.ts'),
    '@/lib/liveMicro/repository':{findActiveLiveMicroByMatch:async()=>null},
    '@/lib/liveMicro/provider':{fetchSoccerSnapshot:async()=>({status,homeScore:0,awayScore:0})},
    '@/lib/liveMicro/operator':{createBinaryMarketOnchain:async()=>{writes++;throw Error('No transaction');}},
  });
  for(status of ['scheduled','finished','unknown'])await assert.rejects(engine.startLiveMicroMarket({providerMatchId:'fixture',providerName:'api-football',windowMinutes:5}),/Match is not live/);
  assert.equal(writes,0);
  const row={window_end:'2026-11-04T18:05:00Z',start_home_score:0,start_away_score:0};
  const end=Date.parse(row.window_end);assert.equal(engine.hasWindowEnded(row,end-1),false);assert.equal(engine.hasWindowEnded(row,end),true);
  assert.equal(engine.detectGoalIncreaseFromStart(row,{homeScore:1,awayScore:0}),true);
  assert.equal(engine.detectGoalIncreaseFromStart(row,{homeScore:0,awayScore:0}),false);
  assert.equal(engine.hasPendingYes({goal_observed:true}),true);
});
test('Crypto: existing 24H-only new price rule and historical short labels; missing end price never proposes a result',async()=>{
  const daily=load()('lib/flashCrypto/daily.ts');let proposals=0;
  const row={id:'fixture',micro_market_type:'flash_crypto_price',linked_market_address:'fixture-market',window_end:'2026-11-01Z',
    payload_start:{price_start:100,token_mint:'fixture-token',source_type:'major'}};
  const engine=privateModule('lib/flashCrypto/engine.ts',['normalizeDuration'],{
    './daily':daily,'./types':{FLASH_CRYPTO_MICRO_TYPE:'flash_crypto_price',FLASH_CRYPTO_GRADUATION_MICRO_TYPE:'flash_crypto_graduation'},
    '@/lib/liveMicro/config':{assertLiveMicroGuards:()=>({})},
    './repository':{listActiveFlashCryptoMicros:async()=>[row]},
    './priceSource':{getFlashCryptoEndSnapshot:async()=>{throw Error('price unavailable');}},
    '@/lib/liveMicro/operator':{proposeResolutionOnchain:async()=>{proposals++;throw Error('No transaction');}},
  });
  assert.equal(engine.normalizeDuration('price',1440),1440);
  for(const duration of [1,3,5]){assert.throws(()=>engine.normalizeDuration('price',duration),/1440/);assert.match(daily.formatFlashCryptoDurationLabel(duration),/minute/);}
  for(const duration of [10,30,60])assert.equal(engine.normalizeDuration('graduation',duration),duration);
  const result=await engine.tickFlashCryptoResolutions();assert.equal(proposals,0);assert.equal(result.resolved,0);assert.ok(result.errors.length);
});
test('Flash integrated DEV proposal is inert; every Sports/Crypto business source and cron remains byte-identical to validated R5',()=>{
  const {proposal}=require('../../flash-dev-plan.cjs');
  assert.equal(proposal.LIVE_MICRO_AUTO_TICK_ENABLED,'false');assert.equal(proposal.REFERRAL_INDEXER_MODE,'DISABLED');
  assert.equal(proposal.REFERRAL_PAYOUT_TREASURY,'');assert.equal(proposal.REFERRAL_PAYOUT_EXECUTION_ENABLED,'false');
  const baseline=require('./fixtures/referral-r5-business-baseline.json');
  for(const [relative,hash] of Object.entries(baseline)) {
    if(relative==='app/src/app/trade/[id]/contest/page.tsx') {
      // Explicit R6 cutover exception: authorized verified-session form, not a Flash/trading engine change.
      const source=fs.readFileSync(path.join(root,relative),'utf8');
      assert.match(source,/await ensureSession\(\)/);assert.match(source,/await contestResolution\(id/);
    } else assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,relative))).digest('hex'),hash,relative);
  }
  assert.ok(Object.keys(baseline).length>30);
});
