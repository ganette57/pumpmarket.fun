'use strict';
// Unit + hook-level UI simulations. No browser login, private environment,
// hosted service, database or blockchain is accessed by this file.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const root=path.resolve(__dirname,'../src');
function loader(mocks={},env={}) {
  const cache=new Map();
  function load(relative) {
    const file=path.isAbsolute(relative)?relative:path.join(root,relative);
    if(mocks[file])return mocks[file];if(cache.has(file))return cache.get(file);
    const module={exports:{}};cache.set(file,module.exports);
    const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,
      target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
    new Function('require','module','exports','process','fetch','window',source)(name=>{
      if(name==='server-only')return {};if(mocks[name])return mocks[name];
      if(name.startsWith('.')||name.startsWith('@/')) {
        const target=name.startsWith('@/')?path.join(root,name.slice(2)):path.resolve(path.dirname(file),name);
        return load(fs.existsSync(target)?target:fs.existsSync(target+'.tsx')?target+'.tsx':target+'.ts');
      }
      return require(name);
    },module,module.exports,{env},mocks.fetch||(()=>{throw Error('Network forbidden');}),{confirm:()=>true});
    cache.set(file,module.exports);return module.exports;
  } return load;
}
function harness() {
  let slots=[],cursor=0,pending=[],dirty=false,fn,tree;
  const same=(a,b)=>a&&b&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
  const memo=(f,deps)=>{const n=cursor++;if(!slots[n]||!same(slots[n].deps,deps))slots[n]={deps,value:f()};return slots[n].value;};
  const react={useRef:value=>{const n=cursor++;return slots[n]||(slots[n]={current:value});},
    useState:value=>{const n=cursor++;if(!slots[n])slots[n]={value};return [slots[n].value,value=>{slots[n].value=typeof value==='function'?value(slots[n].value):value;dirty=true;}];},
    useMemo:memo,useCallback:(f,deps)=>memo(()=>f,deps),
    useEffect:(f,deps)=>{const n=cursor++;const before=slots[n];if(!before||!same(before.deps,deps)){slots[n]={deps,cleanup:before?.cleanup};pending.push(()=>{slots[n].cleanup?.();slots[n].cleanup=f();});}},
  };
  return {react,jsx:{jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})},
    mount(component){fn=component;this.render();},
    render(effects=true){cursor=0;dirty=false;tree=fn({});if(effects)this.effects();return tree;},
    effects(){const work=pending;pending=[];work.forEach(f=>f());},
    async flush(){for(let i=0;i<20;i++){await new Promise(resolve=>setImmediate(resolve));if(dirty)this.render();}},get tree(){return tree;}};
}
function nodes(node) {if(Array.isArray(node))return node.flatMap(nodes);if(!node||typeof node!=='object')return [];return [node,...nodes(node.props?.children)];}
function text(node) {if(Array.isArray(node))return node.map(text).join(' ');if(node==null||typeof node==='boolean')return '';if(typeof node==='object')return text(node.props?.children);return String(node);}
const wallet='2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y';
const row={id:'fixture-commission',signature:'fixture-signature',cluster:'devnet',feeSource:'platform',eligibleFeeLamports:'1000000',commissionLamports:'300000',status:'available',date:'2026-11-01T12:00:00Z',traderWallet:wallet,referrerWallet:wallet,blockReason:null};
const summary={did:'did:privy:adminA',enrolled:true,code:'a'.repeat(32),link:'https://financial.example.test/r/'+'a'.repeat(32),cluster:'devnet',commissionsEnabled:false,referredCount:'1',pendingLamports:'0',availableLamports:'300000',reservedLamports:'0',confirmedPayoutLamports:'0',wallets:[],reportVersion:1,activityVersion:1,activityHistory:[],activeTraderDefinition:'Distinct verified REAL traders, lifetime.',activeTraders:'1',generatedLamports:'300000',commissionHistory:[row],payoutHistory:[]};
const report={cluster:'devnet',paymentExecutionEnabled:false,commissionsEnabled:false,minimumLamports:'10000000',activeTraderDefinition:summary.activeTraderDefinition,
  totals:{generatedLamports:'300000',pendingLamports:'0',availableLamports:'300000',reservedLamports:'0',paidLamports:'0',blockedLamports:'0',cancelledLamports:'0'},
  referrerCount:'1',referredCount:'1',activeTraders:'1',referrers:[{did:summary.did,wallet,referredCount:'1',activeTraders:'1',generatedLamports:'300000',pendingLamports:'0',availableLamports:'300000',reservedLamports:'0',paidLamports:'0',status:'ready'}],commissions:[row],batches:[],pagination:{limit:50,offset:0}};
const detail={cluster:'devnet',referrerWallet:wallet,referredCount:'1',offset:0,referees:[{id:'c'.repeat(64),wallets:[wallet],tradeCount:'1',volumeLamports:'100000000',knownVolumeLamports:'100000000',amountCoverage:'1',commissionLamports:'300000',transactions:[{id:'activity',signature:row.signature,cluster:'devnet',isBuy:true,date:row.date,marketName:'Fixture match',grossLamports:'100000000',platformFeeLamports:'1000000',creatorFeeLamports:'2000000',commissionLamports:'300000',pendingCommissionLamports:'0'}]}]};
const environment={REFERRAL_ADMIN_DEV_ENABLED:'true',REFERRAL_ADMIN_PRIVY_DIDS:'did:privy:adminA',REFERRAL_ATTRIBUTION_CLUSTER:'devnet',
  REFERRAL_ATTRIBUTION_ORIGIN:'https://financial.example.test',REFERRAL_ATTRIBUTION_UI_ENABLED:'true',REFERRAL_INDEXER_MODE:'DISABLED',
  SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',NEXT_PUBLIC_SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',REFERRAL_PG_PROJECT_REF:'gvdgsulnogkmtdbwftcs'};
(async()=>{
  function backend(overrides={},options={}) {
    const calls=[];
    const mocks={
      [path.join(root,'lib/referralFinancial/indexer/automatic.ts')]:{},
      [path.join(root,'lib/admin.ts')]:{getAdminPassword:()=>options.noPassword?'':'synthetic-test-only-password',adminWalletFromRequest:async()=>options.noSession?null:wallet},
      [path.join(root,'lib/referralFinancial/admin/walletProof.ts')]:{
        issueAdminWalletProof:()=>({token:'mock-token',message:'mock-message'}),
        verifyAdminWalletProof:()=>{if(options.noProof)throw Error('Proof missing');return {nonce:'a'.repeat(64),expires:4102444800};},
      },
      [path.join(root,'lib/supabaseServer.ts')]:{supabaseServer:()=>({rpc:async(name,args)=>{calls.push({name,args});return options.error?{data:null,error:options.error}:{data:report,error:null};}})},
    };
    const service=loader(mocks,{...environment,...overrides})('lib/referralFinancial/admin/service.ts');
    return {calls,run:body=>service.financialAdminCommand(new Request('https://financial.example.test/api/admin/referrals',{method:'POST',headers:{origin:options.wrongOrigin?'https://attacker.example':'https://financial.example.test'}}),body)};
  }
  let b=backend();await b.run({action:'overview',did:'did:privy:attacker',actor:'attacker',cluster:'mainnet-beta',role:'postgres',wallet});
  assert.equal(b.calls[0].name,'referral_financial_wallet_admin_command');assert.equal(b.calls[0].args.actor_in,'wallet:'+wallet);
  assert.deepEqual(b.calls[0].args.input_in,{cluster:'devnet',wallet});
  b=backend();await b.run({action:'referrer_details',referrerWallet:wallet,offset:25,did:'forged',cluster:'mainnet-beta'});
  assert.deepEqual(b.calls[0].args.input_in,{cluster:'devnet',referrerWallet:wallet,offset:25});
  for(const options of [{noSession:true},{noProof:true},{noPassword:true},{wrongOrigin:true}]) {
    b=backend({},options);await assert.rejects(b.run({action:'referrer_details',referrerWallet:wallet}));assert.equal(b.calls.length,0);
  }
  for(const body of [{referrerWallet:'not-a-wallet'},{referrerWallet:wallet,offset:-1},{referrerWallet:wallet,offset:10001}]) {
    b=backend();await assert.rejects(b.run({action:'referrer_details',...body}));assert.equal(b.calls.length,0);
  }
  for(const overrides of [{REFERRAL_ADMIN_DEV_ENABLED:'false'},
    {REFERRAL_ATTRIBUTION_CLUSTER:'mainnet-beta'},{REFERRAL_INDEXER_MODE:'ENABLED'},
    {SUPABASE_URL:'https://prod.example'},{NEXT_PUBLIC_SUPABASE_URL:'https://prod.example'},{REFERRAL_PG_PROJECT_REF:'prod'}]) {
    b=backend(overrides);await assert.rejects(b.run({action:'overview'}));assert.equal(b.calls.length,0);
  }
  for(const options of [{noSession:true},{noProof:true},{noPassword:true},{wrongOrigin:true}]) {
    b=backend({},options);await assert.rejects(b.run({action:'overview'}));assert.equal(b.calls.length,0);
  }
  for(const body of [{action:'send'},{action:'confirm_payment'},{action:'approve',batchId:'bad'},
    {action:'set_minimum',minimumLamports:'0'},{action:'set_minimum',minimumLamports:'0.01'},
    {action:'set_minimum',minimumLamports:'9223372036854775808'},{action:'overview',offset:-1},{action:'overview',limit:51},
    {action:'overview',status:'processing'},{action:'prepare',cutoff:'bad',confirm:'DEV_PREPARATION_NO_TRANSFER'},
    {action:'reject',batchId:'00000000-0000-4000-8000-000000000001',reason:'',confirm:'DEV_PREPARATION_NO_TRANSFER'}]) {
    b=backend();await assert.rejects(b.run({...body,...(body.action!=='overview'?{confirm:'DEV_PREPARATION_NO_TRANSFER'}:{})}));assert.equal(b.calls.length,0);
  }
  b=backend();await assert.rejects(b.run({action:'set_minimum',minimumLamports:'10000000'}),/Explicit DEV/);assert.equal(b.calls.length,0);
  b=backend();await b.run({action:'set_minimum',minimumLamports:'900719925474099301',confirm:'DEV_PREPARATION_NO_TRANSFER'});
  assert.equal(b.calls[0].args.input_in.minimumLamports,'900719925474099301');
  b=backend();await b.run({action:'prepare',cutoff:'2026-11-01T12:00:00Z',confirm:'DEV_PREPARATION_NO_TRANSFER',signature:'untrusted',paid:true});
  assert.deepEqual(b.calls[0].args.input_in,{cluster:'devnet',cutoff:'2026-11-01T12:00:00.000Z'});
  b=backend({}, {error:{message:'secret-provider-url-and-password',code:'P0001'}});
  await assert.rejects(b.run({action:'overview'}),error=>!error.message.includes('secret'));
  console.log('PASS: admin session + wallet proof boundary, DEV pin/origin/mode, explicit confirmation, bound authority, no payment action, exact amounts and redacted failures');

  const client=loader()('lib/referralFinancial/journey/client.ts');
  assert.equal(client.assertFinancialSummary(summary,summary.did).generatedLamports,'300000');
  assert.throws(()=>client.assertFinancialSummary({...summary,commissionHistory:[{...row,cluster:'mainnet-beta'}]},summary.did));
  assert.throws(()=>client.assertFinancialSummary({...summary,activeTraders:1},summary.did));
  assert.throws(()=>client.assertFinancialSummary(summary,'did:privy:other'));
  assert.throws(()=>client.assertFinancialSummary({...summary,activityHistory:[{id:'id',signature:'signature',isBuy:true,date:row.date,cluster:'devnet',grossLamports:'0.1'}]},summary.did));
  const h=harness();let current={enabled:true,busy:false,summary,error:null,refresh:()=>{}},legacyReads=0;
  const page=loader({react:h.react,'react/jsx-runtime':h.jsx,
    [path.join(root,'components/wallet/FunMarketWalletProvider.tsx')]:{useFunMarketWallet:()=>({publicKey:null})},
    [path.join(root,'components/referralFinancial/FinancialReferralProvider.tsx')]:{useFinancialReferral:()=>current},
    [path.join(root,'components/referralFinancial/FinancialReferralPanel.tsx')]:{default:()=>null},
    [path.join(root,'components/referralFinancial/FinancialReferralHistory.tsx')]:{default:()=>null},
    [path.join(root,'lib/funPoints.ts')]:{getReferralSummary:async()=>{legacyReads++;return {invited:999,successfulTrades:999,link:'legacy-link'};}},
  })('app/referrals/page.tsx').default;
  h.mount(page);await h.flush();assert.equal(legacyReads,0);assert.ok(text(h.tree).includes(summary.link));
  const stats=nodes(h.tree).filter(n=>typeof n.type==='function'&&n.type.name==='Stat');
  assert.deepEqual(stats.map(n=>n.props.value),['1','1','0.0003']);
  assert.ok(text(h.tree).includes('Illustrative estimate, not guaranteed earnings.'));
  current={...current,summary:null};h.render(false);assert.ok(!text(h.tree).includes(summary.link));
  current={...current,enabled:false};h.render();await h.flush();assert.equal(legacyReads,1);
  console.log('PASS: original user design/calculator retained, financial cards use exact ledger strings, Google identity works without selected wallet, account masking and legacy fallback isolated');

  let external={connected:true,publicKey:{toBase58:()=>wallet},signMessage:async()=>new Uint8Array(64)};
  const ah=harness(),requests=[];let hold;
  const component=loader({react:ah.react,'react/jsx-runtime':ah.jsx,
    '@solana/wallet-adapter-react':{useWallet:()=>external},
    fetch:async(url,options)=>{const body=JSON.parse(options.body);
      if(url.endsWith('/challenge'))return {ok:true,json:async()=>({token:'mock-token',message:'mock-message'})};
      assert.equal(options.headers.authorization,undefined);assert.equal(typeof body.proofSignature,'string');
      requests.push({url,body});
      if(hold)await hold;return {ok:true,json:async()=>body.action==='overview'?report:body.action==='referrer_details'?detail:{ok:true,paymentExecuted:false}};},
  })('components/admin/AdminReferralsPanel.tsx').default;
  ah.mount(component);await ah.flush();assert.equal(requests.length,1);assert.ok(text(ah.tree).includes('fixture-signature'));
  assert.ok(text(ah.tree).includes('0.0003 SOL'));assert.ok(text(ah.tree).includes('Automatic payment execution is unavailable'));
  const button=nodes(ah.tree).find(n=>n.type==='button'&&text(n)==='Prepare batch at current cutoff');
  assert.ok(button);button.props.onClick();button.props.onClick();await ah.flush();
  assert.deepEqual(requests.slice(1).map(r=>r.body.action),['prepare','overview']);
  assert.equal(requests[1].body.confirm,'DEV_PREPARATION_NO_TRANSFER');assert.ok(!requests.some(r=>['send','pay','confirm_payment'].includes(r.body.action)));
  assert.ok(nodes(ah.tree).some(n=>n.type==='details'&&text(n).includes('Payments / Advanced')&&!n.props.open));
  const view=nodes(ah.tree).find(n=>n.type==='button'&&text(n)==='View details');assert.ok(view);view.props.onClick();await ah.flush();
  assert.match(text(ah.tree),/1\s+verified BUY\/SELL transactions/);assert.ok(text(ah.tree).includes('0.1 SOL'));
  assert.ok(nodes(ah.tree).some(n=>typeof n.type==='function'&&n.type.name==='VerifiedActivityList'&&n.props.rows[0].marketName==='Fixture match'));
  assert.equal(requests.at(-1).body.action,'referrer_details');
  const validate=loader()('lib/referralFinancial/reporting.ts').isFinancialReferrerDetails;
  assert.equal(validate(detail,'devnet',wallet),true);assert.equal(validate(detail,'mainnet-beta',wallet),false);
  assert.equal(validate({...detail,referees:[{...detail.referees[0],transactions:[{...detail.referees[0].transactions[0],cluster:'mainnet-beta'}]}]},'devnet',wallet),false);
  const mh=harness();let challenges=0,batches=0;
  const progress={enabled:true,processed:'1',ignored:'0',pending:'0',retry:'0',failed:'0',lastFinishedAt:'2026-11-27T12:00:00Z'};
  const mainReport={...report,cluster:'mainnet-beta',processing:progress};
  const manual=loader({react:mh.react,'react/jsx-runtime':mh.jsx,
    '@solana/wallet-adapter-react':{useWallet:()=>external},
    fetch:async(url,options)=>{
      if(url.endsWith('/challenge')){challenges++;return{ok:true,json:async()=>({token:'fixture',message:'calculate'})};}
      const b=JSON.parse(options.body);
      if(b.action==='calculate_commissions'){batches++;return{ok:true,json:async()=>({status:'processed',done:batches>=2,progress,paymentExecuted:false})};}
      return{ok:true,json:async()=>mainReport};
    },
  },{NEXT_PUBLIC_SOLANA_CLUSTER:'mainnet-beta'})('components/admin/AdminReferralsPanel.tsx').default;
  mh.mount(manual);await mh.flush();
  const calculate=nodes(mh.tree).find(n=>n.type==='button'&&text(n)==='Calculer les commissions');
  assert.equal(calculate.props.disabled,false);calculate.props.onClick();await mh.flush();await new Promise(resolve=>setTimeout(resolve,300));await mh.flush();
  assert.equal(batches,2);assert.equal(challenges,2);
  assert.ok(text(mh.tree).includes('Calculation complete'));assert.ok(text(mh.tree).includes(progress.lastFinishedAt));
  console.log('PASS: manual Admin button signs once, displays progress/date and stops without background polling/payment');
  let release;hold=new Promise(resolve=>{release=resolve;});
  const refresh=nodes(ah.tree).find(n=>n.type==='button'&&text(n)==='Refresh financial data');refresh.props.onClick();
  external={...external,publicKey:{toBase58:()=> 'other-external-wallet'}};ah.render(false);assert.ok(!text(ah.tree).includes('fixture-signature'));
  ah.effects();release();await ah.flush();
  console.log('PASS: admin tab uses only protected financial API, exact SOL display, explicit preparation -> reload, no execution, no polling loop and synchronous old-account masking');
})().catch(error=>{console.error(error);process.exitCode=1;});
