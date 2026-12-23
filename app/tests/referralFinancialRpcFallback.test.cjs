'use strict';
// Entirely synthetic evidence, real IDL decoder and commission core. No sockets,
// environment files, Supabase client or persistent ledger are used by this test.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const ts=require('typescript'),web3=require('@solana/web3.js');
const {BorshCoder,BN}=require('@coral-xyz/anchor');
const root=path.resolve(__dirname,'..'),idl=require('../src/idl/funmarket_pump.json');
const PROGRAM=idl.address,GENESIS='synthetic-devnet',SIGNATURE='s'.repeat(88);
const key=n=>new web3.PublicKey(Buffer.alloc(32,n));
const trader=key(1),treasury=key(2),market=key(3),creator=key(4);
const coder=new BorshCoder(idl);
function eventLog(isBuy=true) {
  const event=coder.events.layouts.get('TradeExecuted'),buffer=Buffer.alloc(512);
  const size=event.layout.encode({market,user:trader,is_buy:isBuy,outcome_index:0,shares:new BN(1),
    amount_lamports:new BN(100000000),platform_fee_lamports:new BN(1000000),creator_fee_lamports:new BN(2000000)},buffer);
  return `Program data: ${Buffer.concat([Buffer.from(event.discriminator),buffer.subarray(0,size)]).toString('base64')}`;
}
function transaction(isBuy=true) {
  return {version:0,slot:200,blockTime:1793500000,
    transaction:{signatures:[SIGNATURE],message:{header:{numRequiredSignatures:1},
      staticAccountKeys:[trader,treasury,market,new web3.PublicKey(PROGRAM)],
      compiledInstructions:[{programIdIndex:3,accountKeyIndexes:[0,1,2],data:new Uint8Array()}]}},
    meta:{err:null,fee:5000,preBalances:[200000000,10000000,10000000,10000000],
      postBalances:[99995000,11000000,109000000,10000000],
      logMessages:[`Program ${PROGRAM} invoke [1]`,eventLog(isBuy),`Program ${PROGRAM} success`]}};
}
const variables={REFERRAL_SOLANA_GENESIS_DEVNET:GENESIS,REFERRAL_SOLANA_GENESIS_MAINNET:'synthetic-mainnet',
  REFERRAL_SOLANA_RPC_DEVNET:'https://primary.invalid',REFERRAL_SOLANA_RPC_MAINNET:'https://main.invalid',
  REFERRAL_SOLANA_RPC_FALLBACKS_DEVNET:'["https://archive.invalid"]',REFERRAL_SOLANA_RPC_FALLBACKS_MAINNET:'[]'};
const saved=Object.fromEntries(Object.keys(variables).map(k=>[k,process.env[k]]));
function scenario(behaviors={}) {
  const calls=[],instances=[];
  class Connection {
    constructor(url,options) {this.rpcEndpoint=url;this.behavior=behaviors[url]||{};instances.push(this);
      assert.equal(options.commitment,'finalized');assert.equal(options.disableRetryOnRateLimit,true);assert.equal(typeof options.fetch,'function');}
    async getGenesisHash() {calls.push([this.rpcEndpoint,'genesis']);if(this.behavior.genesisError)throw Error('offline');return this.behavior.genesis||GENESIS;}
    async getTransaction(signature,options) {calls.push([this.rpcEndpoint,'transaction']);
      assert.equal(signature,SIGNATURE);assert.deepEqual(options,{commitment:'finalized',maxSupportedTransactionVersion:0});
      if(this.behavior.error)throw this.behavior.error;return this.behavior.tx??null;}
  }
  const cache=new Map();
  function load(relative) {
    const file=path.isAbsolute(relative)?relative:path.resolve(root,relative);
    if(cache.has(file))return cache.get(file);
    if(file.endsWith('.json'))return JSON.parse(fs.readFileSync(file,'utf8'));
    const module={exports:{}};cache.set(file,module.exports);
    const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,
      target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText;
    const localRequire=name=>{
      if(name==='server-only')return {};
      if(name==='@solana/web3.js')return {...web3,Connection};
      if(name.startsWith('.')||name.startsWith('@/')) {
        const target=name.startsWith('@/')?path.join(root,'src',name.slice(2)):path.resolve(path.dirname(file),name);
        return load(fs.existsSync(target)?target:`${target}.ts`);
      }
      return require(name);
    };
    new Function('exports','require','module',compiled)(module.exports,localRequire,module);
    cache.set(file,module.exports);return module.exports;
  }
  const network=load('src/lib/referralFinancial/network.ts'),solana=load('src/lib/referralFinancial/indexer/solana.ts');
  return {calls,instances,network,solana,load,read:async()=>solana.fetchFinalizedTransaction(await network.verifiedFinancialRpc('devnet'),SIGNATURE,PROGRAM,'devnet')};
}
module.exports={scenario,transaction,variables,PROGRAM,GENESIS,SIGNATURE,trader,treasury,market,creator,key};
if(require.main===module)(async()=>{
  Object.assign(process.env,variables);
  const archive={'https://archive.invalid':{tx:transaction()}};
  let s=scenario(archive),tx=await s.read();
  assert.equal(s.solana.transactionEvidenceRpc(tx).rpcEndpoint,'https://archive.invalid');
  assert.deepEqual(s.calls.filter(c=>c[1]==='transaction').map(c=>c[0]),['https://primary.invalid','https://archive.invalid']);
  assert.equal(tx.events[0].amountLamports,100000000n);assert.equal(tx.events[0].platformFeeLamports,1000000n);
  for(const failure of [{error:Error('rate limited')},{genesisError:true}]) {
    s=scenario({...archive,'https://primary.invalid':failure});await s.read();
  }
  s=scenario({'https://primary.invalid':{tx:transaction()}});await s.read();
  assert.equal(s.calls.filter(c=>c[0]==='https://archive.invalid').length,0);
  for(const provider of ['https://primary.invalid','https://archive.invalid']) {
    s=scenario({...archive,[provider]:{genesis:'wrong'}});
    await assert.rejects(s.read(),/cluster mismatch/);
    assert.equal(s.calls.filter(c=>c[0]===provider&&c[1]==='transaction').length,0);
  }
  s=scenario();await assert.rejects(s.read(),/temporarily unavailable/);
  s=scenario({'https://primary.invalid':{error:Error('secret-provider-url')},
    'https://archive.invalid':{error:Error('secret-provider-url')}});
  await assert.rejects(s.read(),error=>error.message==='finalized transaction RPC read failed'&&!error.message.includes('secret'));
  for(const bad of [
    {...transaction(),version:1},
    {...transaction(),transaction:{...transaction().transaction,signatures:['different']}},
    {...transaction(),meta:{...transaction().meta,fee:Number.MAX_SAFE_INTEGER+1}},
  ]) {
    s=scenario({...archive,'https://primary.invalid':{tx:bad}});
    await assert.rejects(s.read(),/version|signature mismatch|Unsafe/);
    assert.equal(s.calls.filter(c=>c[0]==='https://archive.invalid').length,0);
  }
  s=scenario({...archive,'https://primary.invalid':{error:Object.assign(Error('version'),{code:-32015})}});
  await assert.rejects(s.read(),/version/);assert.equal(s.calls.filter(c=>c[0]==='https://archive.invalid').length,0);
  for(const invalid of ['bad','{}','["http://archive.invalid"]','["https://user:pass@archive.invalid"]',
    '["https://archive.invalid/#fragment"]','["https://archive.invalid","https://archive.invalid/"]','[1]',
    '["https://one.invalid","https://two.invalid","https://three.invalid"]']) {
    process.env.REFERRAL_SOLANA_RPC_FALLBACKS_DEVNET=invalid;
    assert.throws(()=>scenario().network.financialRpcCandidates('devnet'),/Invalid financial fallback/);
  }
  delete process.env.REFERRAL_SOLANA_RPC_FALLBACKS_DEVNET;
  assert.equal(scenario().network.financialRpcCandidates('devnet').length,1,'no implicit archival vendor');
  Object.assign(process.env,variables);
  assert.equal(scenario().network.financialRpcCandidates('mainnet-beta').length,1,'no cross-cluster fallback');
  delete process.env.REFERRAL_SOLANA_GENESIS_DEVNET;
  assert.throws(()=>scenario().network.financialRpcCandidates('devnet'),/Missing expected/);
  Object.assign(process.env,variables);
  console.log('PASS: finalized-only fallback, per-provider genesis, time-bounded transport, unavailable/rate-limit, no proof shopping, strict version/signature/integer checks and isolated explicit configuration');

  // Real Anchor encoding/decoding -> existing core -> isolated write callbacks.
  // Active settings below are ONLY test fixtures, never the real environment.
  for(const isBuy of [true,false]) {
    s=scenario({'https://archive.invalid':{tx:transaction(isBuy)}});tx=await s.read();
    const {processVerifiedTransaction}=s.load('src/lib/referralFinancial/indexer/core.ts');
    const context={mode:'DRY_RUN',cluster:'devnet',expectedGenesis:GENESIS,programId:PROGRAM,
      platformWallet:treasury.toBase58(),officialCreatorWallets:new Set([creator.toBase58()]),
      settings:{commissionsEnabled:true,activationAt:new Date(1),activationSlot:1n,commissionBps:3000}};
    let official=false,attribution=true,count=0;
    const dependencies={
      loadMarket:async()=>({address:market.toBase58(),genesisHash:GENESIS,ownerProgramId:PROGRAM,
        creator:official?creator.toBase58():key(5).toBase58(),status:'open',resolved:false,cancelled:false}),
      loadVerifiedAttribution:async()=>attribution?{referredWallet:trader.toBase58(),referrerWallet:key(6).toBase58(),
        referredIdentity:'fixture-B',referrerIdentity:'fixture-A',cluster:'devnet',eligibilityId:'fixture',
        genesisHash:GENESIS,verifiedAt:new Date(1),verifiedSlot:1n,revokedAt:null}:null,
      insertCommission:async()=>{count++;},settleCreatorFees:async()=>{count++;},cancelCreatorFees:async()=>{count++;},
    };
    let result=await processVerifiedTransaction(context,tx,dependencies);
    assert.equal(result.status,'processed');assert.equal(result.writes.length,1);
    assert.equal(result.writes[0].commissionLamports,300000n);assert.equal(result.writes[0].isBuy,isBuy);
    official=true;result=await processVerifiedTransaction(context,tx,dependencies);
    assert.deepEqual(result.writes.map(w=>[w.feeSource,w.commissionLamports]),[['platform',300000n],['official_creator',600000n]]);
    assert.equal(count,0,'DRY_RUN must never invoke persistence or settlement');
    attribution=false;result=await processVerifiedTransaction(context,tx,dependencies);
    assert.equal(result.writes.length,0);assert.ok(result.reasons.includes('event_0:missing_verified_attribution'));
    attribution=true;result=await processVerifiedTransaction({...context,settings:{...context.settings,commissionsEnabled:false}},tx,dependencies);
    assert.ok(result.reasons.includes('activation_disabled_or_trade_too_early'));assert.equal(count,0);
    const tampered={...tx,lamportDeltas:new Map([[treasury.toBase58(),999999n]])};
    assert.ok((await processVerifiedTransaction(context,tampered,dependencies)).reasons.includes('platform_fee_transfer_mismatch'));
    assert.ok((await processVerifiedTransaction(context,{...tx,commitment:'confirmed'},dependencies)).reasons.includes('transaction_not_finalized'));
    assert.ok((await processVerifiedTransaction(context,{...tx,error:{InstructionError:[0,'Custom']}},dependencies)).reasons.includes('transaction_failed'));
  }
  console.log('PASS: actual IDL BUY/SELL decode -> verified attribution -> 30% integer plans, user/official separation, actual treasury delta, missing attribution, disabled activation and zero DRY_RUN writes');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  for(const [key,value]of Object.entries(saved))value===undefined?delete process.env[key]:process.env[key]=value;
});
