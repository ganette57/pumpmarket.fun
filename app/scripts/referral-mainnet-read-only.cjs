'use strict';
// Operator invoked only. No private file reading; Node --env-file handles input.
const fs=require('fs'),path=require('path'),ts=require('typescript');
const root=path.resolve(__dirname,'../src');
function loadService(){
 const cache=new Map();
 function load(file){
  if(cache.has(file))return cache.get(file);
  if(file.endsWith('.json'))return JSON.parse(fs.readFileSync(file,'utf8'));
  const m={exports:{}};cache.set(file,m.exports);
  const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText;
  new Function('require','module','exports',source)(name=>{
   if(name==='server-only')return {};
   if(name.startsWith('.')||name.startsWith('@/')){
    const f=name.startsWith('@/')?path.join(root,name.slice(2)):path.resolve(path.dirname(file),name);
    if(!f.startsWith(root+path.sep))throw Error('Module rejected');
    return load(fs.existsSync(f)?f:f+'.ts');
   }return require(name);
  },m,m.exports);
  if(file===path.join(root,'lib/supabaseServer.ts')){
   const factory=m.exports.supabaseServer;
   function guardQuery(query){return new Proxy(query,{get(target,key){
    if(['insert','update','upsert','delete'].includes(key))return()=>{throw Error('Read-only probe blocked write')};
    const value=Reflect.get(target,key,target);return typeof value==='function'?(...args)=>{
     const next=value.apply(target,args);
     return ['select','eq','neq','is','limit','order','filter','single','maybeSingle'].includes(key)?guardQuery(next):next;
    }:value;
   }});}
   m.exports={supabaseServer:()=>{const client=factory();return {
    from:table=>guardQuery(client.from(table)),
    rpc:(name,args)=>{if(name!=='referral_resolve_financial_attribution')throw Error('Read-only probe blocked RPC');return client.rpc(name,args);},
   };}};
  }
  cache.set(file,m.exports);return m.exports;
 }
 const service=load(path.join(root,'lib/referralFinancial/indexer/service.ts'));
 return {...service,checkNetwork:async()=>{
  const rpc=await load(path.join(root,'lib/referralFinancial/network.ts')).verifiedFinancialRpc('mainnet-beta');
  const {PublicKey}=require('@solana/web3.js');
  const program='DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ';
  const account=await rpc.getAccountInfo(new PublicKey(program),'finalized'),slot=await rpc.getSlot('finalized');
  if(!account?.executable || !Number.isSafeInteger(slot)||slot<0)throw Error('Executable finalized program required');
  return {cluster:'mainnet-beta',program,executable:true,genesis:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    finalizedSlot:String(slot),observedAt:new Date().toISOString()};
 }};
}
async function run(signature,factory=loadService){
 if(process.env.NODE_OPTIONS||process.env.NODE_DEBUG||process.env.DEBUG
   || process.env.REFERRAL_PG_PROJECT_REF!=='lrzxrciozsujfpxbazmq'
   || process.env.SUPABASE_URL!=='https://lrzxrciozsujfpxbazmq.supabase.co'
   || process.env.NODE_ENV!=='production' || process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'
   || process.env.REFERRAL_SOLANA_GENESIS_MAINNET!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
   || process.env.REFERRAL_ATTRIBUTION_CLUSTER!=='mainnet-beta'
   || (signature!=='--observe' && !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature||'')))throw Error('Configuration rejected');
 const previous=process.env.REFERRAL_INDEXER_MODE;
 process.env.REFERRAL_INDEXER_MODE='DRY_RUN'; // This process only; no Vercel/environment file mutation.
 try {
  const service=factory(),network=await service.checkNetwork();
  return {network,pipeline:signature==='--observe'?null:await service.processReferralSignature('mainnet-beta',signature,undefined,false)};
 } finally {
  if(previous===undefined)delete process.env.REFERRAL_INDEXER_MODE;else process.env.REFERRAL_INDEXER_MODE=previous;
 }
}
if(require.main===module)run(process.argv[2]).then(result=>{
 console.log(JSON.stringify({status:'READ_ONLY_COMPLETED',result},(_k,v)=>typeof v==='bigint'?v.toString():v));
}).catch(()=>{console.log(JSON.stringify({status:'FAIL',code:'MAINNET_READ_ONLY_REJECTED'}));process.exitCode=1;});
module.exports={run};
