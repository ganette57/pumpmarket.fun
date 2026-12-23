'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path');
const loader=require('./helpers/adminSecurityLoader.cjs');
const core=loader()('lib/referralFinancial/indexer/core.ts');
const now=new Date('2026-11-04T12:00:00Z'),PROGRAM='program',WALLET=new (require('@solana/web3.js').PublicKey)(Buffer.alloc(32,2)).toBase58();
const tx={genesisHash:'dev-genesis',signature:'verified-signature',slot:300n,finalizedAt:now,commitment:'finalized',error:null,
  invokedProgramIds:[PROGRAM],signers:new Set([WALLET]),lamportDeltas:new Map([['treasury',1000000n]]),feePayer:WALLET,feeLamports:5000n,
  topLevelInstructions:[],events:[{kind:'trade',market:'market',trader:WALLET,isBuy:true,amountLamports:100000000n,platformFeeLamports:1000000n,creatorFeeLamports:2000000n}]};
const attribution={genesisHash:'dev-genesis',cluster:'devnet',referredIdentity:'did:privy:B',referrerIdentity:'did:privy:A',eligibilityId:'eligibility',
  referredWallet:WALLET,referrerWallet:'A'.repeat(32),verifiedAt:new Date('2026-11-01Z'),verifiedSlot:100n,revokedAt:null};
const market={genesisHash:'dev-genesis',address:'market',ownerProgramId:PROGRAM,creator:'user-creator',status:'open',resolved:false,cancelled:false};
const settings={commissionsEnabled:false,activationAt:new Date('2026-11-01Z'),activationSlot:200n,commissionBps:3000};
const context={expectedGenesis:'dev-genesis',mode:'DRY_RUN',cluster:'devnet',programId:PROGRAM,platformWallet:'treasury',officialCreatorWallets:new Set(),settings};
const deps=(changes={})=>({loadMarket:async()=>market,loadVerifiedAttribution:async()=>attribution,insertCommission:async()=>{},settleCreatorFees:async()=>{},cancelCreatorFees:async()=>{},...changes});
test('verified BUY/SELL activity is independent of commission activation; no PLAY, invalid fee/ownership/genesis or duplicate fee-source counting',async()=>{
  for(const isBuy of [true,false]){
    const result=await core.processVerifiedTransaction(context,{...tx,events:[{...tx.events[0],isBuy}]},deps());
    assert.equal(core.verifiedActivityWrites(result).length,1);assert.equal(core.verifiedActivityWrites(result)[0].commissionLamports,300000n);
    assert.deepEqual(result.reasons,['activation_disabled_or_trade_too_early']);
  }
  for(const changes of [{genesisHash:'mainnet'},{invokedProgramIds:['PLAY']},{commitment:'confirmed'},
    {signers:new Set()},{lamportDeltas:new Map()},{events:[{...tx.events[0],platformFeeLamports:1n}]}]){
    assert.equal(core.verifiedActivityWrites(await core.processVerifiedTransaction(context,{...tx,...changes},deps())).length,0);
  }
  assert.equal(core.verifiedActivityWrites(await core.processVerifiedTransaction(context,tx,deps({loadVerifiedAttribution:async()=>null}))).length,0);
  const official=await core.processVerifiedTransaction({...context,officialCreatorWallets:new Set(['user-creator'])},tx,deps());
  assert.equal(official.writes.length,2);assert.equal(core.verifiedActivityWrites(official).length,1);
  let writes=0;await core.processVerifiedTransaction({...context,mode:'ENABLED',settings:{...settings,commissionsEnabled:true}},tx,
    deps({insertCommission:async input=>{assert.equal(input.commissionLamports,300000n);writes++;}}));assert.equal(writes,1);
});
test('actual service records activity before independent commission effects, while DISABLED or if commission persistence fails',async()=>{
  let mode='DISABLED',failure=false;const calls=[];
  const db={from:table=>table==='markets'?{select:columns=>{assert.equal(columns,'question');return {eq:(column,address)=>{assert.equal(column,'market_address');assert.equal(address,'market');return {maybeSingle:async()=>({data:{question:'Verified address label'}})};}};}}:
    ({select:()=>({eq:()=>({single:async()=>({data:{commissions_enabled:mode==='ENABLED',activation_at:'2026-11-01Z',activation_slot:'200',commission_bps:3000}})})})}),
    rpc(name,input){if(name==='referral_resolve_financial_attribution')return {maybeSingle:async()=>({data:{referred_did:'did:privy:B',referrer_did:'did:privy:A',eligibility_id:'eligibility',
      referred_wallet:WALLET,referrer_wallet:'A'.repeat(32),verified_at:'2026-11-01Z',verified_slot:'100',eligibility_genesis:'dev-genesis'}})};
      if(name==='referral_record_real_activity'){assert.equal(input.input_in.grossLamports,'100000000');assert.equal(input.input_in.platformFeeLamports,'1000000');assert.equal(input.input_in.creatorFeeLamports,'2000000');assert.equal(input.input_in.marketName,'Verified address label');calls.push('activity');return Promise.resolve({});}
      if(name==='referral_insert_verified_commission'){calls.push('commission');return Promise.resolve(failure?{error:{message:'test-denial'}}:{data:'id'});}
      throw Error('unexpected RPC');}};
  const service=loader({mocks:{'@/lib/supabaseServer':{supabaseServer:()=>db},'./config':{REFERRAL_PROGRAM_IDS:{devnet:PROGRAM},
    REFERRAL_PLATFORM_WALLETS:{devnet:'treasury'},REFERRAL_OFFICIAL_CREATORS:new Set(),referralIndexerMode:()=>mode},
    './solana':{fetchFinalizedTransaction:async()=>tx,transactionEvidenceRpc:()=>({}),fetchMarketSnapshot:async()=>market},
    '../network':{assertFinancialNetwork:async()=>{},expectedFinancialGenesis:()=> 'dev-genesis',verifiedFinancialRpc:async()=>({})}}})('lib/referralFinancial/indexer/service.ts');
  await service.processReferralSignature('devnet',tx.signature,undefined,true);assert.deepEqual(calls,['activity']);
  calls.length=0;mode='ENABLED';await service.processReferralSignature('devnet',tx.signature,undefined,true);assert.deepEqual(calls,['activity','commission']);
  calls.length=0;await service.processReferralSignature('devnet',tx.signature,undefined,true,true);assert.deepEqual(calls,['activity']);
  await assert.rejects(service.processReferralSignature('devnet',tx.signature,undefined,false,true),/activity-only/);
  calls.length=0;failure=true;await assert.rejects(service.processReferralSignature('devnet',tx.signature,undefined,true),/Commission ledger/);
  assert.deepEqual(calls,['activity','commission']);
});
test('automatic discovery paginates a forward gap, resumes history, queues before advancing, and invokes existing verification with activity enabled',async()=>{
  const calls=[],job={cluster:'devnet',wallet:WALLET,head_signature:'old-head',before_signature:null,backfill_complete:true,lease:'lease',forward_before:null,forward_head:null};
  let page=Array.from({length:20},(_,i)=>({signature:`s${20-i}`,slot:300-i,err:null,confirmationStatus:'finalized'}));
  const rpc={getSignaturesForAddress:async(_key,options)=>{calls.push(['discover',options]);return page;}};
  const db={rpc:async(name,input)=>{calls.push([name,input]);if(name==='referral_claim_activity_job')return {data:{...job}};
    if(name==='referral_complete_activity_job'){job.head_signature=input.input_in.head;job.forward_before=input.input_in.forwardBefore;job.forward_head=input.input_in.forwardHead;return {};}
    if(name==='referral_claim_activity_transactions')return {data:[{signature:'s20',slot:'300'}]};return {};}};
  const activity=loader({env:{REFERRAL_ACTIVITY_ENABLED:'true'},mocks:{'@/lib/supabaseServer':{supabaseServer:()=>db},
    '../network':{financialRpcCandidates:()=>[rpc],assertFinancialNetwork:async()=>{},isFinancialGenesisMismatch:()=>false},
    './queue':{recordReferralOutcome:async()=>{}},'./service':{processReferralSignature:async(...args)=>{assert.equal(args[3],true);return {status:'processed',verifiedSlot:300n};}}}})('lib/referralFinancial/indexer/activity.ts');
  await activity.syncReferralActivity('did:privy:A','local-test','devnet');
  assert.equal(job.head_signature,'old-head');assert.equal(job.forward_before,'s1');assert.equal(job.forward_head,'s20');
  assert.ok(calls.findIndex(c=>c[0]==='referral_enqueue_activity')<calls.findIndex(c=>c[0]==='referral_complete_activity_job'));
  page=[{signature:'remaining-gap',slot:200,err:null,confirmationStatus:'finalized'}];
  await activity.syncReferralActivity('did:privy:A','local-test','devnet');
  assert.equal(job.head_signature,'s20');assert.equal(job.forward_before,null);
  assert.ok(calls.filter(c=>c[0]==='discover').some(c=>c[1].before==='s1'&&c[1].until==='old-head'));
});
test('historical metadata enrichment always uses existing verifier in forced DRY_RUN, independently of commission mode',async()=>{
  const calls=[];
  const db={rpc:async(name)=>name==='referral_claim_activity_job'?{data:{cluster:'devnet',wallet:WALLET,backfill_complete:true}}:
    name==='referral_missing_activity_details'?{data:[{signature:'historical-verified'}]}:{data:[]}};
  const sync=loader({env:{REFERRAL_ACTIVITY_ENABLED:'true'},mocks:{'@/lib/supabaseServer':{supabaseServer:()=>db},
    '../network':{financialRpcCandidates:()=>[{getSignaturesForAddress:async()=>[]}],assertFinancialNetwork:async()=>{}},
    './queue':{recordReferralOutcome:async()=>{}},'./service':{processReferralSignature:async(...args)=>{calls.push(args);}}}})('lib/referralFinancial/indexer/activity.ts');
  await sync.syncReferralActivity('did:privy:A','local-test','devnet');
  assert.deepEqual(calls,[['devnet','historical-verified',undefined,true,true]]);
});
test('user dashboard hides technical controls, preserves separate ownership flow, limits retries and never broadcasts',()=>{
  const root=path.resolve(__dirname,'../src'),page=fs.readFileSync(path.join(root,'app/referrals/page.tsx'),'utf8'),history=fs.readFileSync(path.join(root,'components/referralFinancial/FinancialReferralHistory.tsx'),'utf8');
  assert.equal(page.includes('<FinancialReferralPanel compact'),false);assert.ok(page.includes('/referrals/wallet-security'));
  const provider=fs.readFileSync(path.join(root,'components/referralFinancial/FinancialReferralProvider.tsx'),'utf8');
  assert.ok(provider.includes('failures < 3')&&provider.includes('visibilityState'));
  assert.equal(/signTransaction|sendRawTransaction|Revoke financial eligibility|Reserved/.test(history),false);
  assert.ok(fs.readFileSync(path.join(root,'app/referrals/wallet-security/page.tsx'),'utf8').includes('FinancialReferralPanel'));
});
test('local automatic indexer opt-in remains DEV-only, acknowledged, no treasury and no payment execution',()=>{
  const env={NODE_ENV:'development',REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED:'true',REFERRAL_ATTRIBUTION_ORIGIN:'http://localhost:3000',
    NEXT_PUBLIC_SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',
    REFERRAL_PG_PROJECT_REF:'gvdgsulnogkmtdbwftcs',REFERRAL_ATTRIBUTION_CLUSTER:'devnet',NEXT_PUBLIC_SOLANA_CLUSTER:'devnet',
    REFERRAL_SOLANA_RPC_DEVNET:'https://rpc.invalid',REFERRAL_SOLANA_GENESIS_DEVNET:'independent-devnet-pin',
    NEXT_PUBLIC_SOLANA_RPC:'https://api.devnet.solana.com',REFERRAL_INDEXER_MODE:'ENABLED',REFERRAL_DEVNET_COMMISSION_ENABLED:'true',
    REFERRAL_FINANCIAL_ENABLE_ACK:'verified-attribution-v1',REFERRAL_PAYOUT_EXECUTION_ENABLED:'false'};
  assert.equal(loader({env})('lib/referralFinancial/attribution/security.ts').financialOrigin(),'http://localhost:3000');
  for(const change of [{NODE_ENV:'production'},{VERCEL:'1'},{REFERRAL_PG_PROJECT_REF:'lrzxrciozsujfpxbazmq'},
    {REFERRAL_DEVNET_COMMISSION_ENABLED:'false'},{REFERRAL_FINANCIAL_ENABLE_ACK:''},{REFERRAL_PAYOUT_EXECUTION_ENABLED:'true'},
    {REFERRAL_PAYOUT_TREASURY:WALLET}])assert.throws(()=>loader({env:{...env,...change}})('lib/referralFinancial/attribution/security.ts').financialOrigin(),/not approved/);
});
test('optional background tick is disabled by default and requires constant-time server authentication, never client identity/cluster',async()=>{
  let touches=0;
  function route(env){return loader({env,mocks:{'@/lib/supabaseServer':{supabaseServer:()=>({rpc:async()=>{touches++;return {data:'did:privy:B'};}})},
    '@/lib/referralFinancial/attribution/security':{financialCluster:()=> 'devnet',financialEnvironment:()=> 'local-test'},
    '@/lib/referralFinancial/indexer/activity':{syncReferralActivity:async(did,environment,cluster)=>{assert.equal(did,'did:privy:B');assert.equal(environment,'local-test');assert.equal(cluster,'devnet');return {processed:1};}}}})('app/api/referral-financial/activity-tick/route.ts');}
  const url='https://test.invalid/api/referral-financial/activity-tick?cluster=mainnet-beta&did=forged';
  assert.equal((await route({}).GET(new Request(url))).status,202);assert.equal(touches,0);
  const env={REFERRAL_ACTIVITY_ENABLED:'true',REFERRAL_BACKGROUND_ENABLED:'true',CRON_SECRET:'test-placeholder-not-a-real-secret'};
  assert.equal((await route(env).GET(new Request(url))).status,401);assert.equal(touches,0);
  assert.equal((await route(env).GET(new Request(url,{headers:{authorization:'Bearer wrong'}}))).status,401);assert.equal(touches,0);
  const response=await route(env).GET(new Request(url,{headers:{authorization:`Bearer ${env.CRON_SECRET}`}}));
  assert.equal(response.status,200);assert.equal(touches,1);assert.deepEqual(await response.json(),{processed:1});
});
