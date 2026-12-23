'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),load=require('./helpers/adminSecurityLoader.cjs');
const wallet='2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y';
function fixture(options={}){
 let called=0,verified=0;class AttributionError extends Error{}
 const mocks={
  '@/lib/admin':{getAdminPassword:()=>options.noPassword?'':'synthetic',adminWalletFromRequest:async()=>options.noSession?null:wallet},
  '../attribution/security':{AttributionError,canonicalWallet:x=>x,financialCluster:()=> 'mainnet-beta',requireSameOrigin:()=>{if(options.badOrigin)throw Error('origin denied');}},
  '../deployment':{financialProject:()=> 'lrzxrciozsujfpxbazmq',FINANCIAL_PROD_PROJECT:'lrzxrciozsujfpxbazmq'},
  '../indexer/config':{referralIndexerMode:()=> 'ENABLED'},
  '../payouts/external':{},'../payouts/execution':{},
  './walletProof':{issueAdminWalletProof:()=>({message:'challenge'}),verifyAdminWalletProof:()=>{verified++;if(options.noProof)throw Error('proof denied');return{nonce:'a'.repeat(64),expires:4102444800};}},
  '../indexer/automatic':{manualReferralBatch:async proof=>{called++;a.equal(proof.actor,'wallet:'+wallet);return{paymentExecuted:false};}},
  '@/lib/supabaseServer':{supabaseServer:()=>{throw Error('unrelated command forbidden');}},
 };
 const fn=load({env:{REFERRAL_ADMIN_ENABLED:'true'},mocks})('lib/referralFinancial/admin/service.ts').financialAdminCommand;
 return{run:(body,challenge=false)=>fn(new Request('https://funmarket.app/api/admin/referrals'),body,challenge),counts:()=>({called,verified})};
}
const input={action:'calculate_commissions',confirm:'CALCULATE_VERIFIED_MAINNET_NO_PAYOUT'};
test('manual calculation requires Admin session, configured password, origin and wallet proof',async()=>{
 for(const options of [{noPassword:true},{noSession:true},{badOrigin:true},{noProof:true}]){
  const f=fixture(options);await a.rejects(f.run(input));a.equal(f.counts().called,0);
 }
 const f=fixture();await a.rejects(f.run({...input,confirm:'APPROVE_PAYMENT'}));a.equal(f.counts().called,0);
 await f.run({...input,actor:'wallet:attacker',cluster:'devnet',payoutId:'forged'});a.equal(f.counts().called,1);
 a.equal((await f.run(input,true)).message,'challenge');a.equal(f.counts().called,1);
});
test('old Mainnet background/reconciliation/webhook paths refuse financial processing',async()=>{
 for(const [file,method] of [['activity-tick','GET'],['reconcile','POST'],['webhook','POST']]){
  const fn=load({env:{REFERRAL_ATTRIBUTION_CLUSTER:'mainnet-beta',REFERRAL_BACKGROUND_ENABLED:'true'},mocks:{
   '@/lib/referralFinancial/indexer/service':{},'@/lib/referralFinancial/indexer/queue':{},
  }})('app/api/referral-financial/'+file+'/route.ts')[method];
  const res=await fn(new Request('https://funmarket.app/api/referral-financial/'+file));a.equal(res.status,202);a.equal((await res.json()).status,'manual_admin_required');
 }
});
