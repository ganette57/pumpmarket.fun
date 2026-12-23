// Offline mocks only. Never loads a private env file or creates a DB/RPC socket.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),ts=require('typescript');
const root=path.resolve(__dirname,'../src');
const {spawnSync}=require('node:child_process');
const {run,parseArguments,loadService,diagnosticResult,instrumentExports}=require('../scripts/referral-financial-manual-devnet.cjs');
const signature='s'.repeat(88),program='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ';
const env={REFERRAL_INDEXER_MODE:'DISABLED',SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',
  NEXT_PUBLIC_SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',REFERRAL_PG_PROJECT_REF:'gvdgsulnogkmtdbwftcs',
  REFERRAL_DEVNET_MANUAL_ACK:'signature-only-no-payout-v1'};
function loader(environment,mocks={}) {
  const cache=new Map();
  function load(file) {
    if(mocks[file])return mocks[file];if(cache.has(file))return cache.get(file);
    const module={exports:{}};cache.set(file,module.exports);
    const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText;
    new Function('require','module','exports','process',source)(name=>{
      if(name==='server-only')return {};
      if(name.startsWith('.')||name.startsWith('@/')) {
        const target=name.startsWith('@/')?path.resolve(root,name.slice(2)):path.resolve(path.dirname(file),name);
        return load(fs.existsSync(target)?target:target+'.ts');
      }return require(name);
    },module,module.exports,{env:environment});return module.exports;
  }return relative=>load(path.resolve(root,relative));
}
function scenario(options={}) {
  let writes=0,reads=0;
  const date=new Date('2026-11-03T12:00:00Z');
  const tx={signature,genesisHash:'devnet-fixture',slot:110n,finalizedAt:date,commitment:'finalized',error:null,
    invokedProgramIds:[program],signers:new Set(['buyer']),lamportDeltas:new Map([['6szhvTU23WtiKXqPs8vuX5G7JXu2TcUdVJNByNwVGYMV',100n]]),
    events:[{kind:'trade',market:'market',trader:'buyer',isBuy:true,amountLamports:10000n,platformFeeLamports:100n,creatorFeeLamports:200n}],...options.tx};
  const supabase={from:()=>({select:()=>({eq:()=>({single:async()=>({data:{commissions_enabled:true,activation_at:'2026-11-03T11:00:00Z',activation_slot:100,commission_bps:3000,...options.settings},error:null})})})}),
    rpc(name,input){
      if(name==='referral_resolve_financial_attribution')return {maybeSingle:async()=>({data:options.missing?null:{referred_did:'did:privy:b',referrer_did:'did:privy:a',eligibility_id:'eligible',referred_wallet:'buyer',referrer_wallet:'referrer',verified_at:'2026-11-03T11:00:00Z',verified_slot:'105',eligibility_genesis:'devnet-fixture'},error:null})};
      assert.equal(name,'referral_insert_verified_commission');writes++;assert.equal(input.eligible_fee_lamports_in,'100');
      return Promise.resolve({data:'00000000-0000-4000-8000-000000000001',error:null});
    }};
  const load=loader({...env,...options.env},{
    [path.join(root,'lib/supabaseServer.ts')]:{supabaseServer:()=>supabase},
    [path.join(root,'lib/referralFinancial/network.ts')]:{expectedFinancialGenesis:()=> 'devnet-fixture',assertFinancialNetwork:async()=>{if(options.wrongGenesis)throw Error('genesis mismatch');return 'devnet-fixture';},
      verifiedFinancialRpc:async()=>{if(options.wrongGenesis)throw Error('genesis mismatch');return {getSlot:async()=>111};},financialRpc:()=>({getSlot:async()=>111})},
    [path.join(root,'lib/referralFinancial/indexer/solana.ts')]:{transactionEvidenceRpc:()=>null,fetchFinalizedTransaction:async()=>{reads++;return tx;},fetchMarketSnapshot:async()=>({genesisHash:'devnet-fixture',address:'market',ownerProgramId:program,creator:'user-creator',status:'open',resolved:false,cancelled:false})},
  });
  return {service:load('lib/referralFinancial/indexer/service.ts'),get writes(){return writes;},get reads(){return reads;}};
}
(async()=>{
  // Full real CLI module-loader path, including the repeated network.ts import:
  // solana.ts loads it first; service.ts imports the same cached module later.
  // Child gets synthetic env + mock SDKs only; no private file or network.
  const fullLoaderTest=`
    const assert=require('node:assert/strict');
    const realWeb3=require('@solana/web3.js');
    const Module=require('node:module'),original=Module._load;
    let transactionReads=0,historyReads=0,settingsReads=0;
    class OfflineConnection {
      async getGenesisHash(){return 'devnet-fixture';}
      async getTransaction(signature,config){transactionReads++;assert.equal(signature,'s'.repeat(88));
        assert.deepEqual(config,{commitment:'finalized',maxSupportedTransactionVersion:0});return null;}
      async getSignatureStatuses(signatures,config){historyReads++;assert.deepEqual(config,{searchTransactionHistory:true});
        return {value:[{slot:110,err:null,confirmationStatus:'finalized'}]};}
      async getFirstAvailableBlock(){return 100;}
    }
    const query={select(){return this;},eq(){return this;},single(){return this;},then(resolve,reject){settingsReads++;
      return Promise.resolve({data:{commissions_enabled:true,activation_at:'2026-11-03T11:00:00Z',activation_slot:100,commission_bps:3000},error:null}).then(resolve,reject);}};
    Module._load=function(name,...rest){
      if(name==='@solana/web3.js')return {...realWeb3,Connection:OfflineConnection};
      if(name==='@supabase/supabase-js')return {createClient:()=>({from:()=>query,rpc:()=>{throw Error('Unexpected SQL RPC');}})};
      return original.call(this,name,...rest);
    };
    const {loadService,diagnosticResult}=require('./scripts/referral-financial-manual-devnet.cjs');
    loadService().processReferralSignature('devnet','s'.repeat(88),{kind:'manual-devnet',write:false})
      .then(()=>{throw Error('Null transaction unexpectedly accepted');})
      .catch(error=>{
        const report=diagnosticResult(error);
        assert.equal(report.code,'TRANSACTION_FINALIZED_BODY_UNAVAILABLE');
        assert.equal(report.rpcDetails.historyStatus,'finalized');
        assert.equal(report.rpcDetails.transactionSlot,'110');
        assert.equal(transactionReads,1);assert.equal(historyReads,1);assert.equal(settingsReads,1);
        console.log('PASS full cached-loader null response reaches history diagnostics');
      }).catch(error=>{console.error(error);process.exitCode=1;});
  `;
  const full=spawnSync(process.execPath,['-e',fullLoaderTest],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',
    env:{...env,REFERRAL_SOLANA_GENESIS_DEVNET:'devnet-fixture',REFERRAL_SOLANA_RPC_DEVNET:'https://offline.example.test',
      SUPABASE_SERVICE_ROLE_KEY:'OFFLINE-PLACEHOLDER-NOT-A-CREDENTIAL'},timeout:15000});
  assert.equal(full.status,0,full.stdout+full.stderr);
  assert.match(full.stdout,/PASS full cached-loader/);
  // Actual TS/JSON loader and existing dependencies, no function invocation,
  // Supabase client construction, environment-file loading or network access.
  assert.equal(typeof loadService().processReferralSignature,'function');
  const manual=loader(env)('lib/referralFinancial/indexer/manual.ts');
  assert.equal(manual.manualDevnetMode('devnet',false),'DRY_RUN');assert.equal(manual.manualDevnetMode('devnet',true),'ENABLED');
  assert.throws(()=>manual.manualDevnetMode('mainnet-beta',true));
  for(const override of [{REFERRAL_INDEXER_MODE:'ENABLED'},{REFERRAL_INDEXER_MODE:'DRY_RUN'},{REFERRAL_DEVNET_MANUAL_ACK:undefined},{SUPABASE_URL:'https://prod.invalid'},{REFERRAL_PG_PROJECT_REF:'prod'}]) {
    assert.throws(()=>loader({...env,...override})('lib/referralFinancial/indexer/manual.ts').manualDevnetMode('devnet',true));
  }
  let s=scenario();assert.equal((await s.service.processReferralSignature('devnet',signature)).status,'disabled');assert.equal(s.reads,0);
  let result=await s.service.processReferralSignature('devnet',signature,{kind:'manual-devnet',write:false});
  assert.equal(result.status,'processed');assert.equal(result.writes[0].commissionLamports,30n);assert.equal(s.writes,0);
  result=await s.service.processReferralSignature('devnet',signature,{kind:'manual-devnet',write:true});assert.equal(s.writes,1);assert.equal(result.persistedCommissionIds.length,1);
  result=await s.service.processReferralSignature('devnet',signature,{kind:'manual-devnet',write:true});assert.equal(result.persistedCommissionIds[0],'00000000-0000-4000-8000-000000000001');
  s=scenario({missing:true});result=await s.service.processReferralSignature('devnet',signature,{kind:'manual-devnet',write:true});assert.equal(result.status,'rejected');assert.equal(s.writes,0);
  for(const options of [{tx:{commitment:'confirmed'}},{tx:{error:'failed'}},{tx:{slot:99n}},{tx:{genesisHash:'wrong'}},{settings:{commissions_enabled:false}}]) {
    s=scenario(options);assert.equal((await s.service.processReferralSignature('devnet',signature,{kind:'manual-devnet',write:true})).status,'rejected');assert.equal(s.writes,0);
  }
  for(const options of [{tx:{events:[]}},{settings:{commission_bps:2999}},{settings:{activation_slot:Number.MAX_SAFE_INTEGER+1}},{wrongGenesis:true}]) {
    s=scenario(options);await assert.rejects(s.service.processReferralSignature('devnet',signature,{kind:'manual-devnet',write:true}));assert.equal(s.writes,0);
  }
  s=scenario();assert.equal((await s.service.inspectManualDevnetWallet('buyer')).referrerWallet,'referrer');
  assert.throws(()=>parseArguments(['--execute','bad']));assert.throws(()=>parseArguments(['--execute',signature,'--mainnet']));
  let called;
  await run(['--dry-run',signature],()=>({processReferralSignature:async(...args)=>{called=args;return {status:'processed'};}}));
  assert.deepEqual(called,['devnet',signature,{kind:'manual-devnet',write:false}]);
  const fixtureSecret='PRIVATE-PLACEHOLDER-DO-NOT-PRINT';
  const safe=diagnosticResult(Object.assign(new Error('https://example.invalid/?token='+fixtureSecret),{code:fixtureSecret,stack:fixtureSecret}));
  assert.deepEqual(safe,{status:'FAIL',code:'PROCESSING_FAILED'});assert.ok(!JSON.stringify(safe).includes(fixtureSecret));
  assert.equal(diagnosticResult(new Error('Missing SUPABASE_SERVICE_ROLE_KEY')).code,'SERVER_CREDENTIAL_MISSING');
  assert.deepEqual(diagnosticResult(new Error('Unable to load referral settings: '+fixtureSecret)),{status:'FAIL',code:'SETTINGS_READ_FAILED'});
  const cliFailure=await run(['--dry-run','bad']).catch(diagnosticResult);assert.equal(cliFailure.code,'PUBLIC_IDENTIFIER_INVALID');
  let remoteReads=0;
  function fakeQuery(result){const query={select(){return this;},eq(){return this;},single(){return this;},maybeSingle(){return this;},
    then(resolve,reject){remoteReads++;return Promise.resolve(result).then(resolve,reject);}};return query;}
  const client=instrumentExports('/lib/supabaseServer.ts',{supabaseServer:()=>({
    from:()=>fakeQuery({data:null,error:{code:'42501',message:fixtureSecret,details:fixtureSecret}}),
    rpc:()=>fakeQuery({data:null,error:{code:'PGRST202',message:fixtureSecret}})
  })}).supabaseServer();
  await assert.rejects(async()=>await client.from('referral_financial_settings').select('*').eq('cluster','devnet').single(),error=>{
    assert.deepEqual(diagnosticResult(error),{status:'FAIL',code:'SETTINGS_READ_FAILED',remoteCode:'42501'});return true;
  });
  await assert.rejects(async()=>await client.rpc('referral_resolve_financial_attribution',{}).maybeSingle(),error=>{
    assert.deepEqual(diagnosticResult(error),{status:'FAIL',code:'ATTRIBUTION_READ_FAILED',remoteCode:'PGRST202'});return true;
  });
  assert.equal(remoteReads,2,'diagnostics must not repeat any query');
  const successClient=instrumentExports('/lib/supabaseServer.ts',{supabaseServer:()=>({from:()=>fakeQuery({data:{commission_bps:3000},error:null}),
    rpc:()=>fakeQuery({data:'original-uuid',error:null})})}).supabaseServer();
  assert.equal((await successClient.from('settings').select('*').single()).data.commission_bps,3000);
  assert.equal((await successClient.rpc('referral_insert_verified_commission',{})).data,'original-uuid');
  const rateClient=instrumentExports('/lib/supabaseServer.ts',{supabaseServer:()=>({from:()=>fakeQuery({data:{commission_bps:2999},error:null})})}).supabaseServer();
  await assert.rejects(async()=>await rateClient.from('settings').single(),e=>diagnosticResult(e).code==='COMMISSION_RATE_NOT_3000');
  for(const [error,code]of [[new Error('finalized transaction is temporarily unavailable'),'TRANSACTION_NOT_FINALIZED_OR_UNAVAILABLE'],
    [new Error('Unsafe or incomplete finalized integer metadata'),'TRANSACTION_INTEGER_METADATA_UNSAFE'],
    [new Error(fixtureSecret),'TRANSACTION_DECODE_FAILED']]) {
    const wrapped=instrumentExports('/indexer/solana.ts',{fetchFinalizedTransaction:async()=>{throw error;}});
    await assert.rejects(wrapped.fetchFinalizedTransaction(),e=>diagnosticResult(e).code===code);
  }
  const noEvent=instrumentExports('/indexer/solana.ts',{fetchFinalizedTransaction:async()=>({events:[]})});
  await assert.rejects(noEvent.fetchFinalizedTransaction(),e=>diagnosticResult(e).code==='NO_DECODED_TRADE_EVENT');
  const net=instrumentExports('/referralFinancial/network.ts',{financialRpc:()=>({getTransaction:async()=>{throw Error(fixtureSecret);}})});
  await assert.rejects(net.financialRpc().getTransaction(),e=>diagnosticResult(e).code==='TRANSACTION_RPC_READ_FAILED');
  const wrappedFailure=instrumentExports('/indexer/solana.ts',{fetchFinalizedTransaction:async()=>net.financialRpc().getTransaction()});
  await assert.rejects(wrappedFailure.fetchFinalizedTransaction(),e=>diagnosticResult(e).code==='TRANSACTION_RPC_READ_FAILED');
  let transactionReads=0,historyReads=0;
  function missingRpc(status,failHistory=false) {
    return instrumentExports('/referralFinancial/network.ts',{financialRpc:()=>({
      getTransaction:async(sig,config)=>{transactionReads++;assert.equal(sig,signature);assert.deepEqual(config,{commitment:'finalized',maxSupportedTransactionVersion:0});return null;},
      getSignatureStatuses:async(signatures,config)=>{historyReads++;assert.deepEqual(signatures,[signature]);assert.deepEqual(config,{searchTransactionHistory:true});
        if(failHistory)throw Error(fixtureSecret);return {value:[status]};},
      getFirstAvailableBlock:async()=>100
    })}).financialRpc();
  }
  const request={commitment:'finalized',maxSupportedTransactionVersion:0};
  for(const [status,code]of [[{slot:110,err:null,confirmationStatus:'finalized'},'TRANSACTION_FINALIZED_BODY_UNAVAILABLE'],
    [null,'TRANSACTION_NOT_IN_RPC_HISTORY'],[{slot:110,err:null,confirmationStatus:'confirmed'},'TRANSACTION_STATUS_NOT_FINALIZED'],
    [{slot:110,err:{private:fixtureSecret},confirmationStatus:'finalized'},'TRANSACTION_FAILED_ON_CHAIN']]) {
    await assert.rejects(missingRpc(status).getTransaction(signature,request),error=>{
      const report=diagnosticResult(error);assert.equal(report.code,code);assert.equal(report.rpcDetails.transactionBody,'null');
      assert.equal(report.rpcDetails.firstAvailableBlock,'100');assert.ok(!JSON.stringify(report).includes(fixtureSecret));return true;
    });
  }
  assert.equal(transactionReads,4);assert.equal(historyReads,4);
  await assert.rejects(missingRpc(null,true).getTransaction(signature,request),e=>diagnosticResult(e).code==='TRANSACTION_HISTORY_STATUS_UNAVAILABLE');
  assert.equal(diagnosticResult({code:-32015,message:fixtureSecret}).code,'TRANSACTION_VERSION_UNSUPPORTED');
  const body={version:0};let extraReads=0;
  const available=instrumentExports('/referralFinancial/network.ts',{financialRpc:()=>({getTransaction:async()=>body,getSignatureStatuses:async()=>{extraReads++;}})}).financialRpc();
  assert.equal(await available.getTransaction(signature,request),body);assert.equal(extraReads,0);
  console.log('PASS: null versus network/version error, historical status search, finalized status without body remains rejected, no second transaction read and no diagnostic reads on success');
  console.log('PASS: explicit safe diagnostic codes, original success data preserved, RPC versus decode versus SQL-stage distinction, no repeated reads and secret redaction');
  console.log('PASS: manual DEV pin/ack/mode, unchanged disabled endpoints, existing core/resolver/RPC reuse, dry-run zero writes, exact commission receipts, no attribution/genesis/activation/finality bypass and strict CLI');
})().catch(error=>{console.error(error);process.exitCode=1;});
