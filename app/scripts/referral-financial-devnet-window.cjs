'use strict';
// RPC reads only. Prints public observation/SQL, never endpoint or credentials.
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const cache={};
function network(){const file=path.resolve(__dirname,'../src/lib/referralFinancial/network.ts');
  if(cache.network)return cache.network;
  const m={exports:{}};const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  new Function('require','module','exports',source)(name=>{if(name==='server-only')return {};if(name==='@solana/web3.js')return require(name);throw Error('unsupported dependency');},m,m.exports);
  return cache.network=m.exports;
}
async function prepare(){
  if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||process.env.NODE_OPTIONS||process.env.NODE_DEBUG||process.env.DEBUG
    ||process.env.SUPABASE_URL!=='https://gvdgsulnogkmtdbwftcs.supabase.co'||process.env.REFERRAL_PG_PROJECT_REF!=='gvdgsulnogkmtdbwftcs'
    ||process.env.REFERRAL_SOLANA_GENESIS_DEVNET!=='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG')throw Error('DEV config required');
  const net=network(),rpc=await net.verifiedFinancialRpc('devnet');
  const slot=await rpc.getSlot('finalized');if(!Number.isSafeInteger(slot)||slot<=0)throw Error('unsafe slot');
  let sql=fs.readFileSync(path.resolve(__dirname,'../supabase/tests/referral_devnet_open_automatic_window.sql'),'utf8');
  sql=sql.replace('observed_genesis text := null',"observed_genesis text := 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'")
    .replace('observed_slot bigint := null',`observed_slot bigint := ${slot}`)
    .replace('observed_at timestamptz := null',`observed_at timestamptz := '${new Date().toISOString()}'`);
  process.stdout.write(sql);
}
if(require.main===module)prepare().catch(()=>{console.error('FAIL: DEVNET observation unavailable; no database connection or activation attempted.');process.exitCode=1;});
module.exports={prepare};
