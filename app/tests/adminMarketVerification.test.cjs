'use strict';
// Synthetic RPC evidence only; real Anchor IDL encoders/decoders, no network.
const assert=require('node:assert/strict'),path=require('node:path');
const {PublicKey}=require('@solana/web3.js'),{BorshCoder,BN}=require('@coral-xyz/anchor'),bs58=require('bs58').default||require('bs58');
const loader=require('./helpers/adminSecurityLoader.cjs'),idl=require('../src/idl/funmarket_pump.json');
const root=path.resolve(__dirname,'../src'),coder=new BorshCoder(idl),program=idl.address;
const key=n=>new PublicKey(Buffer.alloc(32,n)),admin=new PublicKey(idl.instructions.find(x=>x.name==='admin_finalize').accounts[1].address);
const market=key(2),other=key(3),signature=bs58.encode(Buffer.alloc(64,4)),genesis=key(8).toBase58();
const env={NODE_ENV:'production',ADMIN_ALLOWED_ORIGINS:'https://admin.example.test',ADMIN_PASSWORD:'synthetic-password',
  ADMIN_SESSION_SECRET:'synthetic-session-secret',NEXT_PUBLIC_ADMIN_WALLET:admin.toBase58(),
  ADMIN_SOLANA_CLUSTER:'devnet',NEXT_PUBLIC_SOLANA_CLUSTER:'devnet',ADMIN_SOLANA_GENESIS_HASH:genesis,
  ADMIN_SOLANA_PROGRAM_ID:program,NEXT_PUBLIC_PROGRAM_ID_DEVNET:program,ADMIN_SOLANA_RPC_URL:'https://rpc.example.test'};
function log(name,data) {
  const e=coder.events.layouts.get(name),buffer=Buffer.alloc(512),size=e.layout.encode(data,buffer);
  return `Program data: ${Buffer.concat([Buffer.from(e.discriminator),buffer.subarray(0,size)]).toString('base64')}`;
}
async function fixture(action='approve',options={}) {
  const instruction=options.instruction||(action==='approve'?'admin_finalize':'admin_cancel');
  const noProposal=instruction==='admin_cancel_no_proposal';
  const outcome=options.outcome??1;
  const bytes=coder.instruction.encode(instruction,instruction==='admin_finalize'?{winning_outcome:outcome}:{});
  const event=action==='approve'?log('Finalized',{market,by:admin,winning_outcome:outcome}):log('Cancelled',{market,by:admin,reason:noProposal?{NoProposal24h:{}}:{Admin:{}}});
  const tx={slot:200,blockTime:1793620000,version:0,transaction:{signatures:[signature],message:{
    staticAccountKeys:[admin,market,new PublicKey(program)],header:{numRequiredSignatures:1},
    compiledInstructions:[{programIdIndex:2,accountKeyIndexes:[1,0],data:bytes}]}},
    meta:{err:null,logMessages:[`Program ${program} invoke [1]`,event,`Program ${program} success`]}};
  const state={creator:other,resolution_time:new BN(100),market_type:0,outcome_count:2,b_lamports:new BN(1),q:Array.from({length:10},()=>new BN(1)),
    status:action==='approve'?{Finalized:{}}:{Cancelled:{}},resolved:action==='approve',cancelled:action==='cancel',winning_outcome:action==='approve'?outcome:null,
    proposed_outcome:1,proposed_at:new BN(100),contest_deadline:new BN(101),dispute_count:instruction==='admin_finalize_no_disputes'?0:1,
    max_position_bps:10000,max_trade_shares:new BN(1),cooldown_seconds:new BN(0),creator_fee_escrow:new BN(0),outcome_names:['Yes','No']};
  const response={context:{slot:200},value:{owner:new PublicKey(program),data:await coder.accounts.encode('Market',state)}};
  const calls=[];let actualGenesis=genesis;
  const rpc={
    getGenesisHash:async()=>{calls.push('genesis');return actualGenesis;},
    getTransaction:async(sig,config)=>{calls.push('transaction');assert.deepEqual(config,{commitment:'finalized',maxSupportedTransactionVersion:0});return tx;},
    getAccountInfoAndContext:async(address,config)=>{calls.push('market');assert.equal(address.toBase58(),market.toBase58());assert.deepEqual(config,{commitment:'finalized',minContextSlot:200});return response;},
    getSignaturesForAddress:async(address,config,commitment)=>{calls.push('history');assert.deepEqual(config,{limit:5});assert.equal(commitment,'finalized');return [{signature,err:null,confirmationStatus:'finalized'}];},
  };
  const module=loader({env:{...env}})('lib/adminMarketVerification.ts');
  const input={action,market:market.toBase58(),signature,...(action==='approve'?{winningOutcome:outcome}:{reason:noProposal?'no_proposal_24h':'admin'})};
  return {module,tx,state,response,rpc,calls,input,setGenesis:value=>{actualGenesis=value;},run:()=>module.verifyAdminMarketCommit(input,rpc)};
}
(async()=>{
  for(const [action,instruction]of [['approve','admin_finalize'],['approve','admin_finalize_no_disputes'],['cancel','admin_cancel'],['cancel','admin_cancel_no_proposal']]) {
    const f=await fixture(action,{instruction}),proof=await f.run();assert.equal(proof.signature,signature);assert.equal(proof.slot,200);
    assert.equal(proof.winningOutcome,action==='approve'?1:null);assert.equal(f.calls.filter(c=>c==='transaction').length,1);
  }
  let f=await fixture();const message=f.tx.transaction.message;message.accountKeys=message.staticAccountKeys;delete message.staticAccountKeys;
  message.instructions=message.compiledInstructions.map(ix=>({programIdIndex:ix.programIdIndex,accounts:ix.accountKeyIndexes,data:bs58.encode(ix.data)}));delete message.compiledInstructions;f.tx.version='legacy';await f.run();
  console.log('PASS: real IDL finalize/no-disputes/cancel/no-proposal events and state, legacy/v0, finalized RPC options and genesis-before-evidence');
  const cases=[
    f=>{f.setGenesis(key(9).toBase58());},
    f=>{f.tx.meta.err={InstructionError:[0,'Custom']};},
    f=>{f.tx.transaction.signatures[0]=bs58.encode(Buffer.alloc(64,5));},
    f=>{f.tx.version=1;},
    f=>{f.tx.transaction.message.header.numRequiredSignatures=0;},
    f=>{f.tx.transaction.message.staticAccountKeys[0]=other;},
    f=>{f.tx.transaction.message.staticAccountKeys[2]=other;},
    f=>{f.tx.transaction.message.compiledInstructions[0].accountKeyIndexes=[0,1];},
    f=>{f.tx.transaction.message.compiledInstructions[0].data=coder.instruction.encode('admin_cancel',{});},
    f=>{f.tx.transaction.message.compiledInstructions.push({...f.tx.transaction.message.compiledInstructions[0]});},
    f=>{f.tx.meta.logMessages=[];},
    f=>{f.tx.meta.logMessages=[`Program ${program} invoke [1]`,log('Finalized',{market:other,by:admin,winning_outcome:1}),`Program ${program} success`];},
    f=>{f.tx.meta.logMessages=[`Program ${program} invoke [1]`,log('Finalized',{market,by:other,winning_outcome:1}),`Program ${program} success`];},
    f=>{f.input.winningOutcome=0;},
    f=>{f.response.value.owner=other;},
    f=>{f.response.context.slot=199;},
    f=>{f.response.value.data=Buffer.alloc(8);},
    async f=>{f.response.value.data=await coder.accounts.encode('Market',{...f.state,winning_outcome:0});},
    async f=>{f.response.value.data=await coder.accounts.encode('Market',{...f.state,resolved:false});},
  ];
  for(const mutate of cases){f=await fixture();await mutate(f);await assert.rejects(f.run(),error=>error instanceof f.module.AdminMarketEvidenceError);}
  f=await fixture('cancel');f.input.reason='no_proposal_24h';await assert.rejects(f.run());
  f=await fixture();f.rpc.getTransaction=async()=>null;await assert.rejects(f.run(),/NOT_FINALIZED_OR_UNAVAILABLE/);
  f=await fixture();f.rpc.getTransaction=async()=>{throw Error('https://secret-provider.invalid/?key=sensitive');};
  await assert.rejects(f.run(),error=>error.code==='ADMIN_RPC_TRANSACTION_UNAVAILABLE'&&!error.message.includes('sensitive'));
  for(const field of ['ADMIN_SOLANA_CLUSTER','ADMIN_SOLANA_GENESIS_HASH','ADMIN_SOLANA_RPC_URL','ADMIN_SOLANA_PROGRAM_ID','NEXT_PUBLIC_PROGRAM_ID_DEVNET']) {
    f=await fixture();const module=loader({env:{...env,[field]:''}})('lib/adminMarketVerification.ts');
    await assert.rejects(module.verifyAdminMarketCommit(f.input,f.rpc),/CONFIGURATION_INVALID/);assert.deepEqual(f.calls,[]);
  }
  console.log('PASS: wrong genesis/program/market/signer/instruction/event/outcome/owner/state/version, failed/null transactions and malformed metadata rejected; missing config fails before RPC');

  f=await fixture('cancel');f.input.signature='already_cancelled_onchain';f.input.storedSignature=signature;await f.run();assert.ok(!f.calls.includes('history'));
  f=await fixture('cancel');f.input.signature='already_cancelled_onchain';await f.run();assert.ok(f.calls.includes('history'));
  f=await fixture('cancel');f.input.signature='already_cancelled_onchain';f.rpc.getSignaturesForAddress=async()=>[];await assert.rejects(f.run(),/RESOLUTION_NOT_FOUND/);
  f=await fixture('cancel');f.input.signature='made-up-text';await assert.rejects(f.run(),/INVALID_TRANSACTION_SIGNATURE/);assert.ok(!f.calls.includes('transaction'));
  console.log('PASS: terminal repair verifies stored signatures or bounded finalized discovery; placeholders are never accepted as proof');

  // Route ordering tests: no mutation or PLAY call is possible before a valid
  // evidence result. These are mock sinks, never a database or trading engine.
  const origin='https://admin.example.test';
  function routeFixture(action,{terminal=false,proofError=false,race=false}={}) {
    const state={updates:[],settlements:0,verified:0};
    const row={resolution_status:terminal?(action==='approve'?'finalized':'cancelled'):'proposed',resolved:terminal&&action==='approve',
      cancelled:terminal&&action==='cancel',winning_outcome:1,resolve_tx:terminal?signature:null,cancel_tx:terminal?signature:null};
    const client={from:()=>{
      let writing=false;const b={select:()=>b,eq:()=>b,is:()=>b,update:patch=>{assert.equal(state.verified,1);state.updates.push(patch);writing=true;return b;},
        maybeSingle:async()=>({data:writing?(race?null:{market_address:market.toBase58()}):row,error:null})};return b;
    }};
    const mocks={
      '@supabase/supabase-js':{createClient:()=>client},
      [path.join(root,'lib/playSettlement.ts')]:{settlePlayForMarket:async()=>{assert.equal(state.verified,1);state.settlements++;return {ok:true};}},
    };
    const load=loader({env:{...env,SUPABASE_URL:'https://db.example.test',SUPABASE_SERVICE_ROLE_KEY:'synthetic-not-a-key'},mocks});
    const actual=load('lib/adminMarketVerification.ts');
    mocks[path.join(root,'lib/adminMarketVerification.ts')]={...actual,verifyAdminMarketCommit:async()=>{
      if(proofError)throw new actual.AdminMarketEvidenceError('ADMIN_TRANSACTION_EVIDENCE_MISMATCH');state.verified++;
      return {signature,slot:200,finalizedAt:'2026-11-02T12:00:00Z',winningOutcome:1,cancelReason:'admin'};
    }};
    const adminModule=load('lib/admin.ts'),cookie=adminModule.makeSessionToken(admin.toBase58());
    const route=load(`app/api/admin/market/${action}/commit/route.ts`);
    const request=new Request(origin+'/api/admin/commit',{method:'POST',headers:{origin,'content-type':'application/json',cookie:`admin_session=${cookie}`},
      body:JSON.stringify({market:market.toBase58(),tx_sig:signature,winning_outcome:1,reason:'admin'})});
    return {state,run:()=>route.POST(request)};
  }
  for(const action of ['approve','cancel']) {
    for(const terminal of [false,true]) {
      let r=routeFixture(action,{terminal,proofError:true});assert.equal((await r.run()).status,409);assert.equal(r.state.updates.length+r.state.settlements,0);
      r=routeFixture(action,{terminal});assert.equal((await r.run()).status,200);assert.equal(r.state.settlements,1);assert.equal(r.state.updates.length,terminal?0:1);
    }
    const r=routeFixture(action,{race:true});assert.equal((await r.run()).status,409);assert.equal(r.state.settlements,0);
  }
  console.log('PASS: fresh commits and terminal retries require RPC evidence before every database mutation/PLAY callback; valid admin paths preserved and CAS conflicts stop settlement');
})().catch(error=>{console.error(error);process.exitCode=1;});
