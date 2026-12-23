'use strict';
// Synthetic passwords/HMAC cookies, no private configuration and no services.
const assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path');
const fs=require('node:fs'),ts=require('typescript'),loader=require('./helpers/adminSecurityLoader.cjs');
const root=path.resolve(__dirname,'../src'),origin='https://admin.example.test';
const wallet='2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y';
const base={NODE_ENV:'production',ADMIN_ALLOWED_ORIGINS:origin,ADMIN_PASSWORD:'synthetic-password-only',
  ADMIN_SESSION_SECRET:'synthetic-hmac-secret-only',NEXT_PUBLIC_ADMIN_WALLET:wallet,
  ADMIN_RATE_LIMIT_REDIS_REST_URL:'https://redis.example.test',ADMIN_RATE_LIMIT_REDIS_REST_TOKEN:'synthetic-rest-token-only'};
function request(method='POST',body={},cookie,options={}) {
  const headers={'content-type':'application/json',...(options.noOrigin?{}:{origin:options.origin||origin})};
  if(cookie)headers.cookie=`admin_session=${cookie}`;
  Object.assign(headers,options.headers);
  return new Request((options.host||origin)+'/api/admin/audit',{method,headers,...(method==='GET'?{}:{body:JSON.stringify(body)})});
}
(async()=>{
  let clock={now:Date.now()},env={...base},load=loader({env,clock}),admin=load('lib/admin.ts');
  const token=admin.makeSessionToken(wallet);
  assert.equal(await admin.adminWalletFromRequest(request('GET',{},token,{noOrigin:true})),wallet);
  assert.equal(await admin.isAdminRequest(request('POST',{},token)),true);
  for(const bad of [null,token+'x','faked','%GG',token.replace(/^./,'X')])assert.equal(await admin.adminWalletFromRequest(request('GET',{},bad,{noOrigin:true})),null);
  assert.equal(await admin.adminWalletFromRequest(request('POST',{},token,{noOrigin:true})),null);
  assert.equal(await admin.adminWalletFromRequest(request('POST',{},token,{origin:'https://attacker.example'})),null);
  assert.equal(await admin.adminWalletFromRequest(request('GET',{},token,{host:'https://other.example',noOrigin:true})),null);
  assert.equal(await admin.adminWalletFromRequest(request('GET',{},null,{headers:{cookie:`admin_session=${token}; admin_session=${token}`}})),null);
  const legacyPayload=`${wallet}.${Math.floor(clock.now/1000)}`;
  const legacy=legacyPayload+'.'+crypto.createHmac('sha256',base.ADMIN_SESSION_SECRET).update(legacyPayload).digest('hex');
  assert.equal(await admin.adminWalletFromRequest(request('GET',{},legacy,{noOrigin:true})),null);
  const original=clock.now;clock.now+=7*86400000;assert.equal(await admin.adminWalletFromRequest(request('GET',{},token)),null);clock.now=original;
  clock.now+=60000;const future=admin.makeSessionToken(wallet);clock.now=original;assert.equal(await admin.adminWalletFromRequest(request('GET',{},future)),null);
  env.ADMIN_PASSWORD='changed-synthetic-password';assert.equal(await admin.adminWalletFromRequest(request('GET',{},token)),null);
  for(const missing of ['ADMIN_PASSWORD','ADMIN_SESSION_SECRET','NEXT_PUBLIC_ADMIN_WALLET']) {
    const e={...base,[missing]:''},a=loader({env:e,clock})('lib/admin.ts');
    assert.equal(await a.isAdminRequest(request('GET',{},token)),false);assert.throws(()=>a.makeSessionToken(wallet));
  }
  console.log('PASS: signed-session success, absent/tampered/malformed/duplicate/expired/future/legacy cookies rejected, password rotation and missing config fail closed');

  let redisCalls=0;
  const redis=async(url,options)=>{redisCalls++;assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');
    assert.equal(JSON.parse(options.body)[0],'EVAL');return {ok:true,json:async()=>({result:[1,0]})};};
  for(const [password,candidate,status] of [[undefined,'anything',503],['','anything',503],['   ','anything',503],
    [base.ADMIN_PASSWORD,'wrong',401],[base.ADMIN_PASSWORD,'',401],[base.ADMIN_PASSWORD,base.ADMIN_PASSWORD,200]]) {
    const e={...base};if(password===undefined)delete e.ADMIN_PASSWORD;else e.ADMIN_PASSWORD=password;
    const route=loader({env:e,clock,fetch:redis})('app/api/admin/auth/route.ts');
    const response=await route.POST(request('POST',{wallet,password:candidate}));assert.equal(response.status,status);
    assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(!!response.headers.get('set-cookie'),status===200);
    if(status===200){assert.match(response.headers.get('set-cookie'),/HttpOnly/);assert.match(response.headers.get('set-cookie'),/Secure/);}
  }
  let auth=loader({env:{...base},clock,fetch:redis})('app/api/admin/auth/route.ts');
  assert.equal((await auth.POST(request('POST',{wallet:'wrong',password:base.ADMIN_PASSWORD}))).status,401);
  let before=redisCalls;assert.equal((await auth.POST(request('POST',{wallet,password:base.ADMIN_PASSWORD},null,{origin:'https://evil.example'}))).status,403);assert.equal(redisCalls,before);
  assert.equal((await auth.POST(request('POST',{wallet,password:'x'.repeat(5000)}))).status,413);
  for(const malformed of [{error:'provider-internal-sensitive-message'}, {result:[5,0]}, {result:[1,'bad']}]) {
    auth=loader({env:{...base},clock,fetch:async()=>({ok:true,json:async()=>malformed})})('app/api/admin/auth/route.ts');
    const response=await auth.POST(request('POST',{wallet,password:base.ADMIN_PASSWORD}));assert.equal(response.status,503);
    assert.ok(!(await response.text()).includes('sensitive'));
  }
  auth=loader({env:{...base,ADMIN_RATE_LIMIT_REDIS_REST_TOKEN:''},clock,fetch:redis})('app/api/admin/auth/route.ts');
  assert.equal((await auth.POST(request('POST',{wallet,password:base.ADMIN_PASSWORD}))).status,503);
  auth=loader({env:{...base},clock,fetch:async()=>({ok:true,json:async()=>({result:[0,120]})})})('app/api/admin/auth/route.ts');
  let response=await auth.POST(request('POST',{wallet,password:base.ADMIN_PASSWORD}));assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'120');
  const localEnv={...base,NODE_ENV:'development'};auth=loader({env:localEnv,clock})('app/api/admin/auth/route.ts');
  for(let i=0;i<5;i++)assert.equal((await auth.POST(request('POST',{wallet,password:'wrong'}))).status,401);
  assert.equal((await auth.POST(request('POST',{wallet,password:base.ADMIN_PASSWORD}))).status,429);
  clock.now+=900001;assert.equal((await auth.POST(request('POST',{wallet,password:base.ADMIN_PASSWORD}))).status,200);
  console.log('PASS: mandatory password/wallet/origin, bounded body, no cookies on failure, distributed limiter contract/429, outage denies login and dev-only counter expires');

  // Every administrator mutation must guard before engines/SQL/ticks. Existing
  // public market reads are deliberately not converted to private APIs here.
  let effects=0;
  const mocks={
    '@supabase/supabase-js':{createClient:()=>{effects++;throw Error('Unexpected DB acquisition');}},
    [path.join(root,'lib/liveMicro/config.ts')]:{getLiveMicroFlags:()=>({triggerToken:''})},
    [path.join(root,'lib/liveMicro/autoTick.ts')]:{ensureLiveMicroAutoTickStarted:()=>{effects++;}},
    [path.join(root,'lib/playContests.ts')]:{PLAY_PRIZE_STATUSES:[]},
  };
  const routes=['overview','live-sessions','live-sessions/disable','live-sessions/restore','market/approve','market/cancel',
    'market/approve/commit','market/cancel/commit','market/block','reports','flash-crypto','live-micro/trigger',
    ...['create','preview','current','freeze','result/update','audit','cancel','close','verify'].map(name=>'play-contests/'+name)];
  for(const name of routes) {
    const route=loader({env:{...base},clock,mocks,opaque:true})(`app/api/admin/${name}/route.ts`);
    for(const method of ['POST','PATCH','DELETE',...(name==='reports'||name==='overview'||name==='live-sessions'||name==='play-contests/current'?['GET']:[])]) {
      if(!route[method])continue;
      const result=await route[method](request(method));assert.equal(result.status,401,`${method} ${name}`);
    }
  }
  assert.equal(effects,0,'unauthorized calls may not acquire SQL clients or start automatic ticks');
  console.log('PASS: all existing guarded admin families and newly protected block/reports reject anonymous calls before SQL/engine/operator effects');

  env={...base};load=loader({env,clock});admin=load('lib/admin.ts');const cookie=admin.makeSessionToken(wallet);
  const writes=[];
  function client(){return {from:table=>{
    const b={select:()=>b,eq:()=>b,in:()=>b,order:()=>b,limit:()=>b,range:()=>b,
      single:async()=>({data:{market_address:'market',resolution_status:'open'},error:null}),
      update:patch=>{writes.push({table,patch});return b;},
      then:(resolve,reject)=>Promise.resolve({data:[],count:0,error:null}).then(resolve,reject)};return b;
  }};}
  const safeMocks={'@supabase/supabase-js':{createClient:client}};
  let route=loader({env,clock,mocks:safeMocks})('app/api/admin/market/block/route.ts');
  assert.equal((await route.POST(request('POST',{market_address:'market',action:'block',admin_wallet:'forged'},cookie))).status,200);
  assert.equal(writes.at(-1).patch.blocked_by,wallet);
  route=loader({env,clock,mocks:safeMocks})('app/api/admin/reports/route.ts');
  assert.equal((await route.POST(request('POST',{report_id:'report',action:'reviewed',admin_wallet:'forged'},cookie))).status,200);
  assert.equal(writes.at(-1).patch.reviewed_by,wallet);
  assert.equal((await route.GET(request('GET',{},cookie,{noOrigin:true}))).status,200);
  const production=loader({env:{...base},clock})('lib/admin.ts');
  assert.equal(production.isAdminAutomationRequest(request('POST',{},null,{noOrigin:true,headers:{'x-live-micro-token':'synthetic-machine-token'}}),'synthetic-machine-token'),true);
  assert.equal(production.isAdminAutomationRequest(request('POST',{},null,{origin:'https://evil.example',headers:{'x-live-micro-token':'synthetic-machine-token'}}),'synthetic-machine-token'),false);
  console.log('PASS: legitimate moderation/report reads and writes retained, audited wallet from session only, automation token bounded by canonical host/origin');

  // Source inventory prevents introducing a mutation outside the shared gate.
  const directory=path.join(root,'app/api/admin');
  function inventory(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?inventory(path.join(dir,entry.name)):entry.name==='route.ts'?[path.join(dir,entry.name)]:[]);}
  for(const file of inventory(directory)) {
    const source=fs.readFileSync(file,'utf8'),ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    for(const node of ast.statements)if(ts.isFunctionDeclaration(node)&&['POST','PATCH','PUT','DELETE'].includes(node.name?.text)) {
      if(file.endsWith('/auth/route.ts'))assert.match(source,/adminAuthConfigured/);
      else assert.match(node.body.getText(ast),/adminWalletFromRequest|isAdminRequest|requireAdmin|isAuthorized|financialPost/,'Missing mutation gate in '+path.relative(root,file));
    }
  }
  console.log('PASS: AST inventory of every /api/admin mutation; no production connection or private file accessed');
})().catch(error=>{console.error(error);process.exitCode=1;});
