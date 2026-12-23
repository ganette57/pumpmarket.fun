// Local simulations only: no hosted DB, RPC, browser login, private env or transactions.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const root=path.resolve(__dirname,'../src');
function loader(mocks={},environment={}) {
  const cache=new Map();
  function load(relative) {
    const file=path.resolve(root,relative);
    if(mocks[file])return mocks[file]; if(cache.has(file))return cache.get(file);
    const module={exports:{}};
    const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
    new Function('require','module','exports','process','fetch',source)(name=>{
      if(name==='server-only')return {};
      if(mocks[name])return mocks[name];
      if(name.startsWith('.')||name.startsWith('@/')) {
        const target=name.startsWith('@/')?path.join(root,name.slice(2)):path.resolve(path.dirname(file),name);
        return load(fs.existsSync(target)?target:fs.existsSync(target+'.tsx')?target+'.tsx':target+'.ts');
      }
      return require(name);
    },module,module.exports,{env:environment},mocks.fetch||(()=>{throw Error('Unexpected network access');}));
    cache.set(file,module.exports); return module.exports;
  }return load;
}
function hookHarness() {
  let slots=[],cursor=0,pending=[],dirty=false,component,props,tree;
  const same=(a,b)=>a&&b&&a.length===b.length&&a.every((value,i)=>Object.is(value,b[i]));
  const memo=(fn,deps)=>{const n=cursor++;if(!slots[n]||!same(slots[n].deps,deps))slots[n]={deps,value:fn()};return slots[n].value;};
  const react={
    createContext:()=>({Provider:'context-provider'}),
    useRef:initial=>{const n=cursor++;return slots[n]||(slots[n]={current:initial});},
    useState:initial=>{const n=cursor++;if(!slots[n])slots[n]={value:typeof initial==='function'?initial():initial};return [slots[n].value,value=>{
      slots[n].value=typeof value==='function'?value(slots[n].value):value;dirty=true;
    }];},
    useMemo:memo,useCallback:(fn,deps)=>memo(()=>fn,deps),
    useEffect:(fn,deps)=>{const n=cursor++;const before=slots[n];if(!before||!same(before.deps,deps)){slots[n]={deps,cleanup:before?.cleanup};pending.push(()=>{slots[n].cleanup?.();slots[n].cleanup=fn();});}},
  };
  return {react,jsx:{jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})},
    mount(fn,p){component=fn;props=p;this.render();},
    render(effects=true){cursor=0;dirty=false;tree=component(props);if(effects)this.effects();return tree;},
    effects(){const tasks=pending;pending=[];tasks.forEach(fn=>fn());},
    async flush(){for(let i=0;i<15;i++){await new Promise(resolve=>setImmediate(resolve));if(dirty)this.render();}},
    get tree(){return tree;},get value(){return tree.props.value;},
  };
}
const summary=did=>({did,enrolled:true,code:'a'.repeat(32),link:'https://financial-dev.example.test/r/'+'a'.repeat(32),cluster:'devnet',
  commissionsEnabled:false,referredCount:'1',pendingLamports:'0',availableLamports:'0',reservedLamports:'0',confirmedPayoutLamports:'0',wallets:[]});
let groups=0;const pass=text=>console.log(`PASS ${++groups}: ${text}`);
(async()=>{
  const load=loader();const client=load('lib/referralFinancial/journey/client.ts');
  assert.equal(client.formatFinancialLamports('270215977642229790'),'270215977.64222979');
  assert.equal(client.formatFinancialLamports('1'),'0.000000001');assert.equal(client.formatFinancialLamports('0'),'0');
  assert.equal(client.formatFinancialLamports('bad'),'—');
  assert.throws(()=>client.assertFinancialSummary(summary('did:privy:b'),'did:privy:a'),/Invalid financial response/);
  pass('exact SOL formatting beyond Number precision and response identity isolation');
  let tries=0,waits=0;const signal=new AbortController().signal;
  const enrolled=await client.enrollWithBoundedRetries(async()=>{tries++;if(tries<3)throw new client.FinancialClientError('Embedded wallet creation is pending; retry enrollment',409);return {did:'did:privy:a'};},signal,async()=>{waits++;});
  assert.equal(enrolled.did,'did:privy:a');assert.equal(tries,3);assert.equal(waits,2);
  tries=0;await assert.rejects(client.enrollWithBoundedRetries(async()=>{tries++;throw new client.FinancialClientError('offline',503);},signal,async()=>{}));assert.equal(tries,5);
  tries=0;await assert.rejects(client.enrollWithBoundedRetries(async()=>{tries++;throw new client.FinancialClientError('financial referrer is immutable',409);},signal,async()=>{}));assert.equal(tries,1);
  pass('pending embedded wallet and transient errors retry finitely; business conflicts never loop');
  const wallets=[];tries=0;
  assert.equal(await client.verifyWalletEligibility(async(route,body)=>{wallets.push(body.wallet);return {state:++tries<3?'pending':'ready'};},'wallet-a',signal,async()=>{}),'ready');
  assert.equal(await client.verifyWalletEligibility(async(route,body)=>{wallets.push(body.wallet);return {state:'no_referrer'};},'wallet-b',signal,async()=>{}),'no_referrer');
  assert.deepEqual(wallets,['wallet-a','wallet-a','wallet-a','wallet-b']);
  tries=0;assert.equal(await client.verifyWalletEligibility(async()=>{tries++;return {state:'pending'};},'wallet-a',signal,async()=>{}),'pending');assert.equal(tries,8);
  const cancelled=new AbortController();cancelled.abort();await assert.rejects(client.verifyWalletEligibility(async()=>{throw Error('must not request');},'wallet-a',cancelled.signal));
  pass('independent wallet eligibility, finalization polling cap and cancellation');

  const env={REFERRAL_ATTRIBUTION_ORIGIN:'https://financial-dev.example.test',REFERRAL_ATTRIBUTION_UI_ENABLED:'true',REFERRAL_ATTRIBUTION_ENVIRONMENT:'journey-test',REFERRAL_ATTRIBUTION_CLUSTER:'devnet',REFERRAL_SOLANA_GENESIS_DEVNET:'journey-genesis'};
  const security=loader({},env)('lib/referralFinancial/attribution/security.ts');
  assert.equal(security.financialOrigin(),env.REFERRAL_ATTRIBUTION_ORIGIN);
  for(const origin of ['', 'http://dev.example.test','https://dev.example.test/path','https://user:pass@dev.example.test','https://dev.example.test/','https://localhost']) {
    assert.throws(()=>loader({}, {...env,REFERRAL_ATTRIBUTION_ORIGIN:origin})('lib/referralFinancial/attribution/security.ts').financialOrigin());
  }
  const commands=[];const mockDb={attributionCommand:async(action,input)=>{commands.push({action,input});return {reused:false,expires_at:new Date(Date.now()+10000).toISOString()};}};
  const backendLoad=loader({[path.join(root,'lib/referralFinancial/attribution/database.ts')]:mockDb},env);
  const capture=backendLoad('app/r/[code]/route.ts');
  const captured=await capture.GET(new Request(env.REFERRAL_ATTRIBUTION_ORIGIN+'/r/'+'a'.repeat(32)),{params:{code:'a'.repeat(32)}});
  assert.equal(captured.headers.get('location'),env.REFERRAL_ATTRIBUTION_ORIGIN+'/referrals');
  assert.ok(captured.headers.get('set-cookie').includes('__Host-fm-financial-invite='));
  assert.equal(commands[0].input.origin,env.REFERRAL_ATTRIBUTION_ORIGIN);
  const denied=await capture.GET(new Request('https://attacker.invalid/r/'+'a'.repeat(32)),{params:{code:'a'.repeat(32)}});
  assert.equal(denied.status,403);assert.equal(commands.length,1);
  const disabled=loader({[path.join(root,'lib/referralFinancial/attribution/database.ts')]:mockDb},{...env,REFERRAL_ATTRIBUTION_UI_ENABLED:'false'})('app/r/[code]/route.ts');
  assert.equal((await disabled.GET(new Request(env.REFERRAL_ATTRIBUTION_ORIGIN+'/r/'+'a'.repeat(32)),{params:{code:'a'.repeat(32)}})).status,503);
  assert.equal(commands.length,1);
  pass('explicit canonical HTTPS origin, secure capture, no redirect injection or requests when disabled');

  const localEnv={...env,NODE_ENV:'development',REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED:'true',
    REFERRAL_ATTRIBUTION_ORIGIN:'http://localhost:3000',
    NEXT_PUBLIC_SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',
    REFERRAL_PG_PROJECT_REF:'gvdgsulnogkmtdbwftcs',NEXT_PUBLIC_SOLANA_CLUSTER:'devnet',
    NEXT_PUBLIC_SOLANA_RPC:'https://api.devnet.solana.com',REFERRAL_SOLANA_RPC_DEVNET:'https://api.devnet.solana.com',REFERRAL_INDEXER_MODE:'DISABLED'};
  const localSecurity=loader({},localEnv)('lib/referralFinancial/attribution/security.ts');
  assert.equal(localSecurity.financialOrigin(),'http://localhost:3000');
  const localCookie=localSecurity.financialInviteCookieOptions();
  assert.equal(localCookie.name,'fm-financial-invite-local-dev');assert.equal(localCookie.secure,false);
  assert.equal(localCookie.httpOnly,true);assert.equal(localCookie.sameSite,'lax');assert.equal(localCookie.path,'/');
  const token='b'.repeat(64);
  assert.equal(localSecurity.inviteCookie(new Request('http://localhost:3000',{headers:{cookie:`${localCookie.name}=${token}`}})),token);
  assert.equal(security.inviteCookie(new Request(env.REFERRAL_ATTRIBUTION_ORIGIN,{headers:{cookie:`${localCookie.name}=${token}`}})),null);
  assert.equal(localSecurity.inviteCookie(new Request('http://localhost:3000',{headers:{cookie:`__Host-fm-financial-invite=${token}`}})),null);
  for(const override of [{NODE_ENV:'production'},{NODE_ENV:'test'},{NODE_ENV:undefined},{REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED:undefined},
    ...['VERCEL','VERCEL_ENV','VERCEL_URL','CI','NETLIFY','AWS_EXECUTION_ENV','AWS_LAMBDA_FUNCTION_NAME','K_SERVICE','WEBSITE_INSTANCE_ID','RENDER','FLY_APP_NAME','RAILWAY_ENVIRONMENT','CODESPACES','GITPOD_WORKSPACE_ID'].map(key=>({[key]:'1'})),
    {REFERRAL_INDEXER_MODE:'DRY_RUN'},{REFERRAL_INDEXER_MODE:undefined},{REFERRAL_ATTRIBUTION_CLUSTER:'mainnet-beta'},
    {NEXT_PUBLIC_SOLANA_CLUSTER:'mainnet-beta'},{NEXT_PUBLIC_SOLANA_RPC:'https://api.mainnet-beta.solana.com'},
    {REFERRAL_SOLANA_GENESIS_DEVNET:''},{REFERRAL_SOLANA_RPC_DEVNET:'http://api.devnet.solana.com'},
    {NEXT_PUBLIC_SUPABASE_URL:'https://another-project.supabase.co'},{SUPABASE_URL:undefined},{REFERRAL_PG_PROJECT_REF:'other'},
    ...['http://127.0.0.1:3000','http://localhost:3001','http://localhost:3000/','http://evil.localhost:3000'].map(origin=>({REFERRAL_ATTRIBUTION_ORIGIN:origin}))]) {
    assert.throws(()=>loader({}, {...localEnv,...override})('lib/referralFinancial/attribution/security.ts').financialOrigin());
  }
  localSecurity.requireSameOrigin(new Request('http://localhost:3000/api/referral-financial/enroll',{headers:{origin:'http://localhost:3000',host:'localhost:3000','sec-fetch-site':'same-origin'}}));
  for(const headers of [{origin:'https://evil.invalid'},{origin:'http://localhost:3000','sec-fetch-site':'cross-site'},
    {origin:'http://localhost:3000',host:'deployed.invalid'},{origin:'http://localhost:3000','x-forwarded-host':'deployed.invalid'}]) {
    assert.throws(()=>localSecurity.requireSameOrigin(new Request('http://localhost:3000/api/referral-financial/enroll',{headers})));
  }
  const localRoute=loader({[path.join(root,'lib/referralFinancial/attribution/database.ts')]:mockDb},localEnv)('app/r/[code]/route.ts');
  const localCapture=await localRoute.GET(new Request('http://localhost:3000/r/'+'a'.repeat(32)),{params:{code:'a'.repeat(32)}});
  assert.equal(localCapture.status,303);assert.equal(localCapture.headers.get('location'),'http://localhost:3000/referrals');
  const cookieHeader=localCapture.headers.get('set-cookie');
  assert.ok(cookieHeader.includes('fm-financial-invite-local-dev='));assert.ok(cookieHeader.includes('HttpOnly'));
  assert.ok(/SameSite=lax/i.test(cookieHeader));assert.ok(!/;\s*Secure/i.test(cookieHeader));assert.ok(!/;\s*Domain=/i.test(cookieHeader));
  const localEnroll=loader({[path.join(root,'lib/privyServer.ts')]:{PrivyAuthError:class extends Error {}},
    [path.join(root,'lib/referralFinancial/attribution/service.ts')]:{enrollFinancialIdentity:async()=>({enrolled:true})}},localEnv)('app/api/referral-financial/enroll/route.ts');
  const enrolledLocal=await localEnroll.POST(new Request('http://localhost:3000/api/referral-financial/enroll',{method:'POST',headers:{origin:'http://localhost:3000'},body:'{}'}));
  assert.equal(enrolledLocal.status,200);assert.ok(enrolledLocal.headers.get('set-cookie').includes('fm-financial-invite-local-dev='));
  assert.ok(enrolledLocal.headers.get('set-cookie').includes('Max-Age=0'));
  pass('localhost DEV-only guard, deployment/PROD denial, DEV targets, isolated HttpOnly cookie, same-origin, local redirect and matching deletion');

  class PrivyAuthError extends Error{constructor(message){super(message);this.status=401;}}
  const serviceMocks={
    [path.join(root,'lib/privyServer.ts')]:{PrivyAuthError,readBearerToken:request=>request.headers.get('authorization')?.slice(7),verifyPrivyToken:async token=>{if(token!=='fixture-token')throw new PrivyAuthError('Invalid token');return {userId:'did:privy:verified'};}},
    [path.join(root,'lib/referralFinancial/attribution/database.ts')]:{attributionCommand:async(action,input)=>{commands.push({action,input});return summary(input.did);}},
  };
  const summaryRoute=loader(serviceMocks,env)('app/api/referral-financial/summary/route.ts');
  const req=token=>new Request(env.REFERRAL_ATTRIBUTION_ORIGIN+'/api/referral-financial/summary',{method:'POST',headers:{origin:env.REFERRAL_ATTRIBUTION_ORIGIN,authorization:'Bearer '+token},body:JSON.stringify({did:'did:privy:forged',wallet:'other',cluster:'mainnet-beta'})});
  const valid=await summaryRoute.POST(req('fixture-token'));assert.equal(valid.status,200);
  assert.equal((await valid.json()).did,'did:privy:verified');assert.equal(commands.at(-1).input.did,'did:privy:verified');assert.equal(commands.at(-1).input.cluster,'devnet');
  assert.equal((await summaryRoute.POST(req('forged-token'))).status,401);
  pass('summary authenticates Privy and ignores client identity/wallet/cluster selectors');

  let identity={ready:true,authenticated:true,userId:'did:privy:a',getAccessToken:async()=> 'fixture-a'};
  const harness=hookHarness(),requests=[];let holdA,delayA=false;
  const uiLoad=loader({react:harness.react,'react/jsx-runtime':harness.jsx,
    [path.join(root,'components/privy/PrivyIdentityProvider.tsx')]:{usePrivyIdentity:()=>identity},
    fetch:async(url,options)=>{
      requests.push({url,options});
      const did=options.headers.authorization==='Bearer fixture-a'?'did:privy:a':'did:privy:b';
      if(delayA&&did==='did:privy:a'&&url.endsWith('/enroll'))await new Promise(resolve=>{holdA=resolve;});
      return {ok:true,status:200,json:async()=>url.endsWith('/enroll')?{did,wallet:'embedded',code:'a'.repeat(32),hasReferrer:false}:summary(did)};
    },
  });
  const provider=uiLoad('components/referralFinancial/FinancialReferralProvider.tsx').FinancialReferralProvider;
  harness.mount(provider,{enabled:true,children:null});await harness.flush();
  assert.equal(harness.value.summary.did,'did:privy:a');assert.equal(harness.value.busy,false);
  assert.equal(requests.filter(call=>call.url.endsWith('/enroll')).length,1);
  harness.render();await harness.flush();assert.equal(requests.filter(call=>call.url.endsWith('/enroll')).length,1);
  for(const request of requests)assert.equal(request.options.body,'{}');
  pass('Privy context automatically enrolls once; rerenders do not restart or submit client identities');
  identity={...identity,userId:'did:privy:b',getAccessToken:async()=> 'fixture-b'};
  harness.render(false);assert.equal(harness.value.summary,null);harness.effects();await harness.flush();
  assert.equal(harness.value.summary.did,'did:privy:b');
  identity={...identity,authenticated:false,userId:null};harness.render(false);assert.equal(harness.value.summary,null);harness.effects();await harness.flush();
  const requestCount=requests.length;harness.render();await harness.flush();assert.equal(requests.length,requestCount);
  pass('account change masks old balances immediately; logout cancels work without touching authentication');
  delayA=true;identity={...identity,authenticated:true,userId:'did:privy:a',getAccessToken:async()=> 'fixture-a'};
  harness.render();await harness.flush();assert.equal(typeof holdA,'function');
  identity={...identity,userId:'did:privy:b',getAccessToken:async()=> 'fixture-b'};
  harness.render();await harness.flush();assert.equal(harness.value.summary.did,'did:privy:b');
  holdA();await harness.flush();assert.equal(harness.value.summary.did,'did:privy:b');
  pass('late responses from a previous account never replace the new account summary');
  const remount=hookHarness();
  const remounted=loader({react:remount.react,'react/jsx-runtime':remount.jsx,
    [path.join(root,'components/privy/PrivyIdentityProvider.tsx')]:{usePrivyIdentity:()=>identity},
    fetch:async(url)=>({ok:true,json:async()=>url.endsWith('/enroll')?{did:identity.userId}:summary(identity.userId)}),
  })('components/referralFinancial/FinancialReferralProvider.tsx').FinancialReferralProvider;
  remount.mount(remounted,{enabled:true,children:null});await remount.flush();assert.equal(remount.value.summary.did,'did:privy:b');
  pass('page remount restores through authenticated enrollment; SQL suite verifies persistent idempotence');
  const panelHarness=hookHarness(),walletCalls=[];let signatures=0,refreshes=0,holdSignature=null,delaySignature=false;
  identity={...identity,authenticated:true,userId:'did:privy:a'};
  const financial={enabled:true,busy:false,error:null,summary:summary(identity.userId),refresh:()=>{refreshes++;},
    perform:async(route,body)=>{
      walletCalls.push({route,body});
      if(route==='wallet/challenge')return {challengeId:'fixture-challenge',message:'Financial ownership message; no transaction'};
      if(route==='eligibility')return {state:'ready'};
      return {};
    }};
  const wallet={address:'selected-external-wallet',signMessage:async bytes=>{
    signatures++;assert.equal(new TextDecoder().decode(bytes),'Financial ownership message; no transaction');
    if(delaySignature)await new Promise(resolve=>{holdSignature=resolve;});
    return new Uint8Array(64).fill(2);
  }};
  const panelComponent=loader({react:panelHarness.react,'react/jsx-runtime':panelHarness.jsx,
    [path.join(root,'components/privy/PrivyIdentityProvider.tsx')]:{usePrivyIdentity:()=>identity},
    [path.join(root,'components/wallet/FunMarketWalletProvider.tsx')]:{useFunMarketWallet:()=>wallet},
    [path.join(root,'components/referralFinancial/FinancialReferralProvider.tsx')]:{useFinancialReferral:()=>financial},
  })('components/referralFinancial/FinancialReferralPanel.tsx').default;
  const findButton=(node,text)=>{
    if(!node)return null;
    if(Array.isArray(node)){for(const item of node){const found=findButton(item,text);if(found)return found;}return null;}
    if(node.type==='button'&&node.props.children===text)return node;
    return typeof node==='object'?findButton(node.props?.children,text):null;
  };
  panelHarness.mount(panelComponent,{});await panelHarness.flush();
  let button=findButton(panelHarness.tree,'Verify selected wallet by message signature');assert.ok(button);
  await Promise.all([button.props.onClick(),button.props.onClick()]);await panelHarness.flush();
  assert.deepEqual(walletCalls.map(call=>call.route),['wallet/challenge','wallet/verify','eligibility']);
  assert.equal(walletCalls[0].body.wallet,'selected-external-wallet');assert.equal(walletCalls[1].body.challengeId,'fixture-challenge');
  assert.equal(typeof walletCalls[1].body.signature,'string');assert.equal(signatures,1);assert.equal(refreshes,1);
  pass('external wallet UI signs a message once, submits proof, then checks eligibility; never a transaction');
  delaySignature=true;button=findButton(panelHarness.tree,'Verify selected wallet by message signature');
  const pendingProof=button.props.onClick();await panelHarness.flush();assert.equal(typeof holdSignature,'function');
  identity={...identity,userId:'did:privy:b'};panelHarness.render();await panelHarness.flush();
  const before=walletCalls.length;holdSignature();await pendingProof;await panelHarness.flush();
  assert.equal(walletCalls.length,before);assert.equal(refreshes,1);
  pass('account switch during a wallet popup cancels stale proof and prevents requests for the new identity');
  const legacy=fs.readFileSync(path.join(root,'app/referrals/page.tsx'),'utf8');
  assert.ok(legacy.includes('getReferralSummary(wallet)')&&legacy.includes('/referrals/wallet-security'));
  assert.equal(legacy.includes('<FinancialReferralPanel compact />'),false,'technical controls stay off the public dashboard');
  assert.ok(fs.readFileSync(path.join(root,'app/referrals/wallet-security/page.tsx'),'utf8').includes('<FinancialReferralPanel compact />'));
  assert.ok(legacy.includes('if (financial.enabled) return;'),'financial mode must not fetch or mix legacy statistics');
  const panel=fs.readFileSync(path.join(root,'components/referralFinancial/FinancialReferralPanel.tsx'),'utf8');
  assert.equal(panel.includes('funPoints'),false);assert.equal(panel.includes('signTransaction'),false);assert.ok(panel.includes('signMessage'));
  pass('financial panel is separate from retained Fun Points and cannot sign transactions');
  console.log(`RESULT: ${groups} local journey simulation groups PASS; no hosted service contacted.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
