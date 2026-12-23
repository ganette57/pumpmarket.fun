'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { Keypair, Transaction } = require('@solana/web3.js');
const load = require('./helpers/adminSecurityLoader.cjs');
const treasury = Keypair.fromSeed(new Uint8Array(32).fill(7));
const recipient = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58();
const intent = { id:'00000000-0000-4000-8000-000000000001',cluster:'devnet',source:treasury.publicKey.toBase58(),
  recipient,amountLamports:'10000000',batchStatus:'approved',payoutStatus:'approved',approvedBy:'wallet:'+Keypair.fromSeed(new Uint8Array(32).fill(11)).publicKey.toBase58() };
test('PROD deployment pin requires the exact project, HTTPS origin, mainnet and independent acknowledgement; no DEV fallback', () => {
  const { financialProject } = load()('lib/referralFinancial/deployment.ts');
  const prod = { NODE_ENV:'production',REFERRAL_PG_PROJECT_REF:'lrzxrciozsujfpxbazmq',REFERRAL_PRODUCTION_ACK:'mainnet-prod-configured-v1',
    REFERRAL_ATTRIBUTION_CLUSTER:'mainnet-beta',NEXT_PUBLIC_SOLANA_CLUSTER:'mainnet-beta',REFERRAL_ATTRIBUTION_ENVIRONMENT:'production',
    REFERRAL_ATTRIBUTION_ORIGIN:'https://funmarket.app',SUPABASE_URL:'https://lrzxrciozsujfpxbazmq.supabase.co',
    NEXT_PUBLIC_SUPABASE_URL:'https://lrzxrciozsujfpxbazmq.supabase.co',REFERRAL_SOLANA_GENESIS_MAINNET:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' };
  assert.equal(financialProject(prod),'lrzxrciozsujfpxbazmq');
  for(const delta of [{NODE_ENV:'development'},{REFERRAL_PRODUCTION_ACK:''},{REFERRAL_PG_PROJECT_REF:'gvdgsulnogkmtdbwftcs'},
    {SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co'},{REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED:'true'},
    {REFERRAL_SOLANA_GENESIS_MAINNET:'wrong'}]) assert.throws(()=>financialProject({...prod,...delta}));
});
test('Admin-exported capability is validated server-side; distinct treasury signs exact transaction offline, never broadcasts', async () => {
  let current = {...intent}, blockhashValid = true, reads = 0;
  const rpc = { getLatestBlockhash:async()=>({blockhash:'11111111111111111111111111111111',lastValidBlockHeight:100}),
    isBlockhashValid:async()=>({value:blockhashValid}),getBlockHeight:async()=>90 };
  const module = load({env:{ADMIN_SESSION_SECRET:'fixture-only',REFERRAL_PAYOUT_PREPARATION_ENABLED:'true',REFERRAL_PAYOUT_TREASURY:intent.source},mocks:{
    '../attribution/security': { financialCluster:()=> 'devnet', canonicalWallet:value=>value },
    '../network':{ financialRpc:()=>rpc,assertFinancialNetwork:async()=>{} },
    '@/lib/supabaseServer':{supabaseServer:()=>({rpc:async(name,args)=>{
      if(name==='referral_pin_external_payout_package')return {data:{unsignedTransaction:args.input_in.unsignedTransaction,lastValidBlockHeight:args.input_in.lastValidBlockHeight},error:null};
      assert.equal(name,'referral_read_approved_payout_plan');assert.equal(args.payout_id_in,intent.id);reads++;return {data:current,error:null};
    }})},
  }})('lib/referralFinancial/payouts/external.ts');
  const file = await module.exportPayoutPackage(intent,rpc);
  const pack = await module.verifyPayoutPackage(file.packageToken,true);
  assert.equal(pack.intent.source,intent.source);assert.notEqual(pack.intent.source,pack.intent.approvedBy.slice(7));
  const tx = Transaction.from(Buffer.from(pack.unsignedTransaction,'base64'));
  const before = tx.serializeMessage(); tx.sign(treasury);
  assert.ok(tx.verifySignatures());assert.ok(tx.serializeMessage().equals(before));
  const beforeRead=reads;
  await assert.rejects(module.verifyPayoutPackage(file.packageToken+'x',true));assert.equal(reads,beforeRead);
  assert.throws(()=>module.decodePayoutPackage(file.packageToken,Date.now()+301000),/Expired/);
  blockhashValid=false;await assert.rejects(module.verifyPayoutPackage(file.packageToken,true),/expired/);blockhashValid=true;
  current={...intent,recipient:treasury.publicKey.toBase58()};await assert.rejects(module.verifyPayoutPackage(file.packageToken,true));
  current={...intent,payoutStatus:'processing'};await assert.rejects(module.verifyPayoutPackage(file.packageToken,true),/no longer available/);
  const source=fs.readFileSync(path.join(__dirname,'../src/app/referrals/treasury-sign/page.tsx'),'utf8');
  assert.doesNotMatch(source,/sendRawTransaction|sendTransaction|secretKey|usePrivy/);
  assert.match(source,/address !== verified.pack.intent.source/);
  assert.match(source,/signTransaction/);
});
