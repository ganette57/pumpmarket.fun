'use strict';
// Operator CLI only. Importing opens no connection; --inspect / --dry-run are
// explicit read-only connected operations. --execute additionally requires the
// short-lived owner-approved SQL gate. No wallet keys or transaction submission.
const fs=require('node:fs'),path=require('node:path');
// Diagnostic-only wrappers: no raw message, stack, URL, header or credential
// crosses this boundary. The normal Next/indexer modules are not modified.
const diagnosticCodes=new Set([
  'CLI_ARGUMENTS_INVALID','PUBLIC_IDENTIFIER_INVALID','DEBUG_CONFIGURATION_REJECTED','MODULE_LOAD_FAILED',
  'MANUAL_CLUSTER_NOT_DEVNET','GLOBAL_MODE_NOT_DISABLED','MANUAL_ACK_MISSING_OR_INVALID','DEV_PROJECT_CONFIGURATION_INVALID',
  'MANUAL_CONFIGURATION_REJECTED','GENESIS_PIN_MISSING','RPC_CONFIGURATION_INVALID','RPC_GENESIS_READ_FAILED','GENESIS_MISMATCH',
  'TRANSACTION_RPC_READ_FAILED','TRANSACTION_NOT_FINALIZED_OR_UNAVAILABLE','TRANSACTION_METADATA_MISSING',
  'TRANSACTION_VERSION_UNSUPPORTED','TRANSACTION_FINALIZED_BODY_UNAVAILABLE','TRANSACTION_NOT_IN_RPC_HISTORY',
  'TRANSACTION_STATUS_NOT_FINALIZED','TRANSACTION_FAILED_ON_CHAIN','TRANSACTION_HISTORY_STATUS_UNAVAILABLE',
  'TRANSACTION_INTEGER_METADATA_UNSAFE','TRANSACTION_DECODE_FAILED','MARKET_RPC_READ_FAILED','MARKET_ACCOUNT_DECODE_FAILED',
  'SUPABASE_CLIENT_CONFIGURATION_FAILED','SERVER_CREDENTIAL_MISSING','SERVER_URL_MISSING','SETTINGS_READ_FAILED','ATTRIBUTION_READ_FAILED','COMMISSION_RPC_FAILED',
  'SETTLEMENT_RPC_FAILED','CANCELLATION_RPC_FAILED','SUPABASE_AUTH_REJECTED','COMMISSION_RATE_NOT_3000',
  'NO_DECODED_TRADE_EVENT','MULTIPLE_OR_NON_BUY_EVENTS','MANUAL_BUY_REQUIREMENT_FAILED','ACTIVATION_SLOT_UNSAFE',
  'ELIGIBILITY_GENESIS_MISMATCH','ELIGIBILITY_NOT_READY','PROCESSING_FAILED','TRANSACTION_SIGNATURE_MISMATCH'
]);
class DiagnosticError extends Error {
  constructor(code,source) {
    super(diagnosticCodes.has(code)?code:'PROCESSING_FAILED');this.diagnosticCode=this.message;
    const remote=source?.code;
    const sqlStates=new Set(['42501','22P02','23505','23514','P0001','P0002','25000','25006','08006','28000','28P01','40001','40P01','57014']);
    if(typeof remote==='string'&&(/^PGRST[0-9]{3}$/.test(remote)||sqlStates.has(remote)))this.remoteCode=remote;
  }
}
function classified(error,fallback) {
  if(error instanceof DiagnosticError)return error;
  if(error?.code===-32015)return new DiagnosticError('TRANSACTION_VERSION_UNSUPPORTED');
  const known={
    'Invalid Solana signature':'PUBLIC_IDENTIFIER_INVALID',
    'Missing SUPABASE_SERVICE_ROLE_KEY':'SERVER_CREDENTIAL_MISSING',
    'Missing SUPABASE_URL':'SERVER_URL_MISSING',
    'Financial RPC cluster mismatch':'GENESIS_MISMATCH',
    'Financial transaction signature mismatch':'TRANSACTION_SIGNATURE_MISMATCH',
    'Unsupported financial transaction version':'TRANSACTION_VERSION_UNSUPPORTED',
    'Invalid financial fallback RPC configuration':'RPC_CONFIGURATION_INVALID',
    'Financial RPC genesis read failed':'RPC_GENESIS_READ_FAILED',
    'finalized transaction RPC read failed':'TRANSACTION_RPC_READ_FAILED',
    'finalized transaction is temporarily unavailable':'TRANSACTION_NOT_FINALIZED_OR_UNAVAILABLE',
    'finalized transaction metadata is unavailable':'TRANSACTION_METADATA_MISSING',
    'Unsafe or incomplete finalized integer metadata':'TRANSACTION_INTEGER_METADATA_UNSAFE',
    'Unsafe activation slot':'ACTIVATION_SLOT_UNSAFE',
    'Stored financial eligibility genesis mismatch':'ELIGIBILITY_GENESIS_MISMATCH',
    'Wallet has no matching ready financial attribution':'ELIGIBILITY_NOT_READY',
    'Manual DEVNET test requires exactly one BUY event at 3000 bps':'MANUAL_BUY_REQUIREMENT_FAILED',
    'Invalid API key':'SUPABASE_AUTH_REJECTED'
  };
  let code=known[error?.message];
  if(!code&&typeof error?.message==='string') {
    const prefixes={'Missing expected financial genesis for ':'GENESIS_PIN_MISSING',
      'Unable to load referral settings:':'SETTINGS_READ_FAILED','Unable to load verified attribution:':'ATTRIBUTION_READ_FAILED',
      'Commission ledger write failed:':'COMMISSION_RPC_FAILED','Creator settlement failed:':'SETTLEMENT_RPC_FAILED',
      'Creator cancellation failed:':'CANCELLATION_RPC_FAILED'};
    for(const [prefix,value]of Object.entries(prefixes))if(error.message.startsWith(prefix)){code=value;break;}
  }
  return new DiagnosticError(code||fallback,error);
}
async function missingTransactionDiagnostic(rpc,signature) {
  // Diagnostic reads only, once, AFTER getTransaction returned null. A status
  // never replaces the finalized transaction body or its financial validation.
  let status,historyAvailable=false,firstAvailable;
  await Promise.all([
    (async()=>{try {
      const response=await rpc.getSignatureStatuses([signature],{searchTransactionHistory:true});
      if(Array.isArray(response?.value)&&response.value.length===1){status=response.value[0];historyAvailable=true;}
    }catch{/* Only a fixed diagnostic status is exposed. */}})(),
    (async()=>{try {
      const slot=await rpc.getFirstAvailableBlock();
      if(Number.isSafeInteger(slot)&&slot>=0)firstAvailable=slot;
    }catch{/* Retention metadata may be unavailable without hiding null. */}})()
  ]);
  const confirmation=['processed','confirmed','finalized'].includes(status?.confirmationStatus)?status.confirmationStatus:'unknown';
  const code=!historyAvailable?'TRANSACTION_HISTORY_STATUS_UNAVAILABLE'
    :status===null?'TRANSACTION_NOT_IN_RPC_HISTORY'
    :status?.err!=null?'TRANSACTION_FAILED_ON_CHAIN'
    :confirmation==='finalized'?'TRANSACTION_FINALIZED_BODY_UNAVAILABLE':'TRANSACTION_STATUS_NOT_FINALIZED';
  const error=new DiagnosticError(code);
  const slot=Number.isSafeInteger(status?.slot)&&status.slot>=0?status.slot:undefined;
  error.rpcDetails={transactionBody:'null',commitment:'finalized',maxSupportedTransactionVersion:0,
    historySearch:true,historyStatus:!historyAvailable?'unavailable':status===null?'not_found':confirmation,
    ...(slot!==undefined?{transactionSlot:String(slot)}:{}),
    ...(firstAvailable!==undefined?{firstAvailableBlock:String(firstAvailable)}:{}),
    ...(slot!==undefined&&firstAvailable!==undefined?{transactionBeforeAvailableBlocks:slot<firstAvailable}:{})};
  return error;
}
function protect(code,fn) {
  return (...args)=>{
    try {
      const result=fn(...args);
      return result&&typeof result.then==='function'
        ? Promise.resolve(result).catch(error=>{throw classified(error,code);}) : result;
    }catch(error){throw classified(error,code);}
  };
}
function queryDiagnostic(builder,code,onResult) {
  return new Proxy(builder,{get(target,key){
    if(key==='then')return (resolve,reject)=>Promise.resolve(target).then(result=>{
      if(result?.error)throw classified(result.error,code);
      onResult?.(result);return result;
    }).then(resolve,reject);
    const value=Reflect.get(target,key,target);
    if(typeof value!=='function')return value;
    return (...args)=>{
      const next=value.apply(target,args);
      return next&&typeof next.then==='function'?queryDiagnostic(next,code,onResult):next;
    };
  }});
}
function instrumentExports(file,exports) {
  if(file.endsWith('/lib/supabaseServer.ts'))return {...exports,supabaseServer:protect('SUPABASE_CLIENT_CONFIGURATION_FAILED',()=>{
    const client=exports.supabaseServer();
    return new Proxy(client,{get(target,key){
      if(key==='from')return (...args)=>queryDiagnostic(target.from(...args),'SETTINGS_READ_FAILED',result=>{
        if(result?.data&&Number(result.data.commission_bps)!==3000)throw new DiagnosticError('COMMISSION_RATE_NOT_3000');
      });
      if(key==='rpc')return (name,...args)=>{
        const codes={referral_resolve_financial_attribution:'ATTRIBUTION_READ_FAILED',referral_insert_verified_commission:'COMMISSION_RPC_FAILED',
          referral_settle_official_creator_commissions:'SETTLEMENT_RPC_FAILED',referral_cancel_official_creator_commissions:'CANCELLATION_RPC_FAILED'};
        return queryDiagnostic(target.rpc(name,...args),codes[name]||'PROCESSING_FAILED');
      };
      const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
    }});
  })};
  if(file.endsWith('/indexer/manual.ts'))return {...exports,manualDevnetMode:protect('MANUAL_CONFIGURATION_REJECTED',(...args)=>{
    try{return exports.manualDevnetMode(...args);}catch(error){
      let code='MANUAL_CONFIGURATION_REJECTED';
      if(args[0]!=='devnet')code='MANUAL_CLUSTER_NOT_DEVNET';
      else if(process.env.REFERRAL_INDEXER_MODE!=='DISABLED')code='GLOBAL_MODE_NOT_DISABLED';
      else if(process.env.SUPABASE_URL!=='https://gvdgsulnogkmtdbwftcs.supabase.co'
        ||process.env.NEXT_PUBLIC_SUPABASE_URL!=='https://gvdgsulnogkmtdbwftcs.supabase.co'
        ||process.env.REFERRAL_PG_PROJECT_REF!=='gvdgsulnogkmtdbwftcs')code='DEV_PROJECT_CONFIGURATION_INVALID';
      else if(process.env.REFERRAL_DEVNET_MANUAL_ACK!=='signature-only-no-payout-v1')code='MANUAL_ACK_MISSING_OR_INVALID';
      throw new DiagnosticError(code);
    }
  })};
  if(file.endsWith('/referralFinancial/network.ts')) {
    const proxies=new WeakMap(),wrapped=new WeakSet();
    const observe=rpc=>{
      if(wrapped.has(rpc))return rpc;if(proxies.has(rpc))return proxies.get(rpc);
      const proxy=new Proxy(rpc,{get(target,key){
        const codes={getGenesisHash:'RPC_GENESIS_READ_FAILED',getTransaction:'TRANSACTION_RPC_READ_FAILED',getAccountInfoAndContext:'MARKET_RPC_READ_FAILED'};
        const value=Reflect.get(target,key,target);
        if(typeof value!=='function')return value;
        if(key==='getTransaction')return protect('TRANSACTION_RPC_READ_FAILED',async(...parameters)=>{
          const transaction=await value.apply(target,parameters);
          if(transaction===null)throw await missingTransactionDiagnostic(target,parameters[0]);
          return transaction;
        });
        return codes[key]?protect(codes[key],value.bind(target)):value.bind(target);
      }});
      proxies.set(rpc,proxy);wrapped.add(proxy);return proxy;
    };
    return {...exports,
      expectedFinancialGenesis:protect('GENESIS_PIN_MISSING',exports.expectedFinancialGenesis),
      assertFinancialNetwork:protect('RPC_GENESIS_READ_FAILED',exports.assertFinancialNetwork),
      financialRpc:protect('RPC_CONFIGURATION_INVALID',(...args)=>observe(exports.financialRpc(...args))),
      ...(exports.verifiedFinancialRpc?{verifiedFinancialRpc:protect('RPC_GENESIS_READ_FAILED',async(...args)=>observe(await exports.verifiedFinancialRpc(...args)))}:{}),
      ...(exports.financialRpcCandidates?{financialRpcCandidates:protect('RPC_CONFIGURATION_INVALID',(...args)=>exports.financialRpcCandidates(...args).map(observe))}:{})
    };
  }
  if(file.endsWith('/indexer/solana.ts'))return {...exports,
    fetchFinalizedTransaction:protect('TRANSACTION_DECODE_FAILED',async(...args)=>{
      const transaction=await exports.fetchFinalizedTransaction(...args);
      if(transaction.events.length===0)throw new DiagnosticError('NO_DECODED_TRADE_EVENT');
      if(transaction.events.length!==1||transaction.events[0].kind!=='trade'||!transaction.events[0].isBuy)
        throw new DiagnosticError('MULTIPLE_OR_NON_BUY_EVENTS');
      return transaction;
    }),
    fetchMarketSnapshot:protect('MARKET_ACCOUNT_DECODE_FAILED',exports.fetchMarketSnapshot)};
  return exports;
}
function diagnosticResult(error) {
  const safe=classified(error,'PROCESSING_FAILED');
  return {status:'FAIL',code:safe.diagnosticCode,...(safe.remoteCode?{remoteCode:safe.remoteCode}:{}),
    ...(safe.rpcDetails?{rpcDetails:safe.rpcDetails}:{})};
}
function loadService() {
  const ts=require('typescript'),root=path.resolve(__dirname,'../src'),cache=new Map();
  function load(file) {
    if(cache.has(file))return cache.get(file);
    if(file.endsWith('.json'))return JSON.parse(fs.readFileSync(file,'utf8'));
    const module={exports:{}};cache.set(file,module.exports);
    const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true,resolveJsonModule:true}}).outputText;
    new Function('require','module','exports',source)(name=>{
      if(name==='server-only')return {};
      if(name.startsWith('.')||name.startsWith('@/')) {
        const target=name.startsWith('@/')?path.resolve(root,name.slice(2)):path.resolve(path.dirname(file),name);
        if(!target.startsWith(root+path.sep))throw Error('invalid module');
        return load(fs.existsSync(target)?target:target+'.ts');
      }
      return require(name);
    },module,module.exports);
    module.exports=instrumentExports(file,module.exports);
    // Later imports must receive these instrumented exports, not the original
    // object cached before evaluation (which bypassed the RPC null diagnostic).
    cache.set(file,module.exports);
    return module.exports;
  }
  return load(path.join(root,'lib/referralFinancial/indexer/service.ts'));
}
function parseArguments(args) {
  if(args.length!==2 || !['--inspect-wallet','--dry-run','--execute'].includes(args[0]))throw new DiagnosticError('CLI_ARGUMENTS_INVALID');
  const [mode,value]=args;
  if(mode==='--inspect-wallet'?!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value):!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value))throw new DiagnosticError('PUBLIC_IDENTIFIER_INVALID');
  return {mode,value};
}
async function run(args,serviceFactory=loadService) {
  const {mode,value}=parseArguments(args);
  if(process.env.NODE_OPTIONS||process.env.NODE_DEBUG||process.env.DEBUG)throw new DiagnosticError('DEBUG_CONFIGURATION_REJECTED');
  const service=protect('MODULE_LOAD_FAILED',serviceFactory)();
  if(mode==='--inspect-wallet')return service.inspectManualDevnetWallet(value);
  const result=await service.processReferralSignature('devnet',value,{kind:'manual-devnet',write:mode==='--execute'});
  // Labels distinguish computed plans from acknowledged ledger UUIDs. No token,
  // RPC URL, credentials, arbitrary RPC errors, or BigInt-to-Number conversion.
  return result;
}
if(require.main===module)run(process.argv.slice(2)).then(result=>{
  console.log(JSON.stringify(result,(_key,value)=>typeof value==='bigint'?value.toString():value,null,2));
  if('status' in result && result.status!=='processed')process.exitCode=2;
}).catch(error=>{console.error(JSON.stringify(diagnosticResult(error)));process.exitCode=1;});
module.exports={parseArguments,run,loadService,diagnosticResult,instrumentExports};
