'use strict';
const a=require('node:assert/strict'),{test}=require('node:test');
const {run}=require('../scripts/referral-mainnet-read-only.cjs');
test('Mainnet probe pins PROD and forces DRY_RUN without activity or credentials in output; missing configuration never constructs client',async()=>{
 let touched=0;
 await a.rejects(run('3'.repeat(88),()=>{touched++;throw Error()}));a.equal(touched,0);
 const env={REFERRAL_PG_PROJECT_REF:'lrzxrciozsujfpxbazmq',SUPABASE_URL:'https://lrzxrciozsujfpxbazmq.supabase.co',
  NODE_ENV:'production',REFERRAL_SOLANA_GENESIS_MAINNET:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  REFERRAL_ATTRIBUTION_CLUSTER:'mainnet-beta',REFERRAL_INDEXER_MODE:'DISABLED'};
 const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 try {
  const output=await run('3'.repeat(88),()=>({checkNetwork:async()=>({executable:true}),
   processReferralSignature:async(...args)=>{a.equal(process.env.REFERRAL_INDEXER_MODE,'DRY_RUN');a.deepEqual(args,['mainnet-beta','3'.repeat(88),undefined,false]);return{status:'processed'}}}));
  a.equal(output.network.executable,true);a.equal(process.env.REFERRAL_INDEXER_MODE,'DISABLED');
 }finally{for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
