'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),loader=require('./helpers/adminSecurityLoader.cjs'),path=require('path');
const signature='3'.repeat(88),anchor='4'.repeat(88),program='DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ';
function fixture({rows=[{signature,slot:110,confirmationStatus:'finalized',err:null}],job={activation_slot:'100',program_id:program,lease:'fixture',head:null},enabled=true,pending='0',discovering=false,busy=false,fail=false}={}){
 const state={calls:[],saved:[],processed:0,queue:[]};
 const progress={enabled:true,discovering,pending,processed:'0',ignored:'0',retry:'0',failed:'0'};
 const mocks={
  '@/lib/supabaseServer':{supabaseServer:()=>({rpc:async(name,args)=>{state.calls.push(args.action_in);switch(args.action_in){
   case'start_run':return{data:busy?{busy:true}:{runLease:'run'},error:null};
   case'status':return{data:progress,error:null};case'claim':return{data:job,error:null};
   case'next':return{data:{signature,slot:'110'},error:null};case'complete':state.saved.push(args.input_in);progress.discovering=!args.input_in.done;progress.pending=String(args.input_in.rows.length);break;
   case'finish_run':state.finish=args.input_in;break;default:throw Error('unexpected action');}return{data:{},error:null};}})},
  [path.resolve(__dirname,'../src/lib/referralFinancial/attribution/security.ts')]:{financialCluster:()=> 'mainnet-beta'},
  [path.resolve(__dirname,'../src/lib/referralFinancial/network.ts')]:{verifiedFinancialRpc:async()=>({getSignaturesForAddress:async(k,opts,commitment)=>{a.equal(commitment,'finalized');a.equal(opts.limit,50);return rows}}),expectedFinancialGenesis:()=> 'pin'},
  [path.resolve(__dirname,'../src/lib/referralFinancial/indexer/config.ts')]:{referralIndexerMode:()=> 'ENABLED',REFERRAL_PROGRAM_IDS:{'mainnet-beta':program}},
  [path.resolve(__dirname,'../src/lib/referralFinancial/indexer/queue.ts')]:{recordReferralOutcome:async(c,o)=>{state.queue.push(o);progress.pending='0';},advanceReferralCheckpoint:async()=>{}},
  [path.resolve(__dirname,'../src/lib/referralFinancial/indexer/service.ts')]:{processReferralSignature:async()=>{state.processed++;if(fail)throw Error('private-url');return{verifiedSlot:110n,status:'processed'}}},
 };
 const mod=loader({env:{REFERRAL_MANUAL_CALCULATION_ENABLED:enabled?'true':'false',REFERRAL_ACTIVITY_ENABLED:'true'},mocks})('lib/referralFinancial/indexer/automatic.ts');
 return{state,run:()=>mod.manualReferralBatch({nonce:'a'.repeat(64),expires:4102444800,actor:'wallet:'+'A'.repeat(32)})};
}
test('manual discovery bounded and durable without user sessions, no processing before full snapshot',async()=>{
 const f=fixture();const r=await f.run();a.deepEqual(f.state.saved[0].rows,[{signature,slot:'110'}]);a.equal(f.state.processed,0);a.equal(r.paymentExecuted,false);
 const pages=fixture({rows:Array.from({length:50},()=>({signature,slot:110,confirmationStatus:'finalized',err:null}))});await pages.run();a.equal(pages.state.saved[0].done,false);a.equal(pages.state.processed,0);
 const disabled=fixture({enabled:false});a.equal((await disabled.run()).status,'disabled');a.equal(disabled.state.calls.length,0);
});
test('one chronological queued transaction per batch, concurrent run refused and redacted retry persisted',async()=>{
 let f=fixture({pending:'10'});await f.run();a.equal(f.state.processed,1);a.equal(f.state.saved.length,0);a.equal(f.state.queue[0].state,'processed');
 f=fixture({busy:true});a.equal((await f.run()).status,'busy');a.equal(f.state.saved.length,0);a.equal(f.state.processed,0);
 f=fixture({pending:'1',fail:true});const r=await f.run();a.equal(r.code,'VERIFIED_TRANSACTION_RETRY');a.equal(f.state.queue[0].state,'retry');a.ok(!JSON.stringify(r).includes('private-url'));a.equal(f.state.finish.error,r.code);
});
test('historical boundary, archival anchor and finalized history fail closed',async()=>{
 let f=fixture({rows:[{signature,slot:99,confirmationStatus:'finalized',err:null}]});await f.run();a.deepEqual(f.state.saved[0].rows,[]);
 f=fixture({job:{activation_slot:'100',program_id:program,head:anchor,lease:'fixture'}});a.equal((await f.run()).code,'ARCHIVAL_ANCHOR_UNAVAILABLE');a.equal(f.state.saved.length,0);
 f=fixture({rows:[{signature,slot:110,confirmationStatus:'confirmed',err:null}]});a.equal((await f.run()).status,'paused');a.equal(f.state.processed,0);
});
test('no Referral cron, public timer removed; two resolution crons preserved',()=>{
 const fs=require('fs'),config=JSON.parse(fs.readFileSync(path.join(__dirname,'../vercel.json'),'utf8'));
 a.deepEqual(config.crons,[{path:'/api/cron/finalize-no-disputes',schedule:'0 2 * * *'},{path:'/api/cron/stale-no-propose',schedule:'0 3 * * *'}]);
 a.equal(fs.existsSync(path.join(__dirname,'../src/app/api/referral-financial/ingest-tick/route.ts')),false);
});
