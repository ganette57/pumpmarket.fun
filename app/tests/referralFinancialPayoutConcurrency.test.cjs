'use strict';
// Native PostgreSQL only, three independent Unix-socket connections. No RPC.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {Client}=require('pg');
const [directory,port]=process.argv.slice(2);
assert.match(directory||'',/^\/(?:private\/)?tmp\/funmarket-payout-native\.[a-zA-Z0-9]+$/);
assert.match(port||'',/^\d{4,5}$/);
const database=`payout_r4_${Date.now()}`,root=fs.realpathSync(directory);
const clients=[];
async function connect(db){const c=new Client({host:directory,port:Number(port),user:'postgres',database:db,
  connectionTimeoutMillis:3000,statement_timeout:8000});await c.connect();clients.push(c);await c.query("set timezone='UTC'");return c;}
const q=(c,s,p)=>c.query(s,p);
async function waitLock(observer,pid,kind){const until=Date.now()+3000;
  while(Date.now()<until){const r=await q(observer,"select wait_event_type,wait_event from pg_stat_activity where pid=$1",[pid]);
    if(r.rows[0]?.wait_event_type==='Lock'&&(!kind||r.rows[0].wait_event===kind))return;await new Promise(r=>setTimeout(r,15));}
  throw Error('second backend did not actually block');}
let admin,created=false;
(async()=>{try{
  admin=await connect('postgres');
  assert.equal(fs.realpathSync((await q(admin,'show data_directory')).rows[0].data_directory),path.join(root,'data'));
  await q(admin,`create database ${database}`);created=true;
  const a=await connect(database),b=await connect(database),observer=await connect(database);
  const pidA=(await q(a,'select pg_backend_pid() pid')).rows[0].pid;
  const pidB=(await q(b,'select pg_backend_pid() pid')).rows[0].pid;assert.notEqual(pidA,pidB);
  await q(a,`do $$ begin
    if not exists(select 1 from pg_roles where rolname='anon') then create role anon;end if;
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated;end if;
    if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls;end if;
    if not exists(select 1 from pg_roles where rolname='authenticator') then create role authenticator noinherit;end if;
    end $$;
    alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
    alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;`);
  const sqlRoot=path.resolve(__dirname,'../supabase/production');
  await q(a,fs.readFileSync(path.join(sqlRoot,'00_referral_preflight_read_only.sql'),'utf8'));
  let bundle=fs.readFileSync(path.resolve(__dirname,'../supabase/production/01_referral_mainnet_install.sql'),'utf8');
  // Public project approval substituted ONLY in this positively identified disposable DB.
  bundle=bundle.replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'");
  await q(a,bundle);
  await q(a,fs.readFileSync(path.resolve(__dirname,'../supabase/production/02_referral_postflight_read_only.sql'),'utf8'));
  await q(a,fs.readFileSync(path.join(sqlRoot,'00_referral_preflight_read_only.sql'),'utf8'));
  const activation=fs.readFileSync(path.join(sqlRoot,'05_enable_commissions_guarded.sql'),'utf8');
  await assert.rejects(q(a,activation),/explicit PROD commission-only approval/);await q(a,'rollback');
  const approved=activation.replace('approved_project text := null',"approved_project text := 'lrzxrciozsujfpxbazmq'")
    .replace('approved_action text := null',"approved_action text := 'ENABLE_MAINNET_COMMISSIONS_NO_PAYMENTS'")
    .replace('observed_genesis text := null',"observed_genesis text := '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'")
    .replace('observed_finalized_slot bigint := null','observed_finalized_slot bigint := 100')
    .replace('observed_at timestamptz := null',"observed_at timestamptz := clock_timestamp()-interval '1 second'");
  await assert.rejects(q(a,approved.replace("interval '1 second'","interval '2 minutes'")),/fresh independently/);await q(a,'rollback');
  await q(a,approved);
  await q(a,fs.readFileSync(path.join(sqlRoot,'06_commissions_postflight_read_only.sql'),'utf8'));
  await assert.rejects(q(a,approved),/never move historical/);await q(a,'rollback');
  const freeze=fs.readFileSync(path.join(sqlRoot,'04_freeze_financial.sql'),'utf8')
    .replace('approved_project text:=null',"approved_project text:='lrzxrciozsujfpxbazmq'");
  await q(a,freeze);
  assert.equal((await q(a,"select activation_slot from public.referral_financial_settings where cluster='mainnet-beta'")).rows[0].activation_slot,'101');
  console.log('PASS native: preflight before/after install; guarded activation/stale rejection; payment lock maintained; freeze preserves boundary');
  const source='A'.repeat(32),recipient='B'.repeat(32),amount='10000000';
  const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  async function payout(n){const batch=uuid(n*2),id=uuid(n*2+1);
    await q(a,`insert into public.referral_payout_batches(id,cluster,period_start,period_end,scheduled_payout_date,
      status,total_lamports,payout_count,minimum_payout_lamports,created_by,approved_by,approved_at)
      values($1,'mainnet-beta',date '2020-01-06'+($2::int*7)-7,date '2020-01-06'+($2::int*7),
      date '2020-01-06'+($2::int*7),'approved',10000000,1,10000000,'fixture','wallet:fixture',now());`,[batch,n]);
    await q(a,`insert into public.referral_payouts(id,batch_id,referrer_wallet,amount_lamports,status) values($1,$2,$3,10000000,'approved')`,[id,batch,recipient]);
    const plan={payoutId:id,cluster:'mainnet-beta',source,recipient,amountLamports:amount,signature:`fixture-signature-${n}`,
      signedTransaction:`fixture-signed-${n}`,unsignedTransaction:`fixture-unsigned-${n}`,blockhash:`fixture-block-${n}`,
      lastValidBlockHeight:'999999',feeLamports:'5000',balanceSlot:'100',balanceLamports:'10005000'};
    await q(a,'select public.referral_pin_external_payout_package($1::jsonb)',[JSON.stringify(plan)]);return plan;}
  const claim=(c,p)=>q(c,'select public.referral_claim_payout_execution($1::jsonb) result',[JSON.stringify(p)]);
  // Fake treasury exists only in the isolated native test, no blockchain signatures/broadcasts.
  await q(a,'update public.referral_payout_execution_settings set treasury_wallet=$1 where cluster=\'mainnet-beta\'',[source]);
  const one=await payout(1),two=await payout(2),three=await payout(3),four=await payout(4);
  await assert.rejects(claim(a,one),/disabled/);
  await q(a,"update public.referral_payout_execution_settings set enabled=true where cluster='mainnet-beta'");
  await q(a,'begin');await claim(a,one);await q(b,'begin');
  let pending=claim(b,one);pending.catch(()=>{});await waitLock(observer,pidB);
  await q(a,'commit');const replay=await pending;await q(b,'commit');
  assert.equal(replay.rows[0].result.signature,one.signature);
  assert.equal((await q(a,'select attempt_count from public.referral_payouts where id=$1',[one.payoutId])).rows[0].attempt_count,1);
  await assert.rejects(claim(b,{...one,signature:'replacement'}),/cannot be replaced/);
  console.log('PASS native: duplicate concurrent claim waits; one intent/attempt; replacement rejected');
  // Different batches share a treasury. The second MUST wait on the source/cluster advisory lock.
  await q(a,'begin');await claim(a,{...two,balanceLamports:'20010000'});await q(b,'begin');
  pending=claim(b,{...three,balanceLamports:'20010000'});pending.catch(()=>{});await waitLock(observer,pidB,'advisory');
  await q(a,'commit');await assert.rejects(pending,/insufficient unreserved/);await q(b,'rollback');
  assert.equal((await q(a,'select count(*)::int n from public.referral_payout_execution_intents')).rows[0].n,2);
  console.log('PASS native: independent batches serialize funding; stale shared balance cannot over-reserve');
  await q(a,'begin');await claim(a,{...three,balanceLamports:'30015000'});await q(b,'begin');
  pending=claim(b,{...three,balanceLamports:'30015000'});pending.catch(()=>{});await waitLock(observer,pidB);
  await q(a,'rollback');await pending;await q(b,'commit');
  assert.equal((await q(a,'select attempt_count from public.referral_payouts where id=$1',[three.payoutId])).rows[0].attempt_count,1);
  console.log('PASS native: rolled-back claim leaves no reservation/attempt and waiting retry succeeds once');
  const receipt={payoutId:one.payoutId,cluster:'mainnet-beta',signature:one.signature,amountLamports:amount,
    feeLamports:'5000',slot:'200',finalizedAt:'2026-11-04T12:00:00Z'};
  const confirm=c=>q(c,'select public.referral_record_finalized_payout($1::jsonb)',[JSON.stringify(receipt)]);
  await q(a,'begin');await confirm(a);await q(b,'begin');pending=confirm(b);pending.catch(()=>{});
  await waitLock(observer,pidB);await q(a,'commit');await pending;await q(b,'commit');
  assert.equal((await q(a,"select count(*)::int n from public.referral_payout_audit where payout_id=$1 and new_status='confirmed'",[one.payoutId])).rows[0].n,1);
  await assert.rejects(q(b,'select public.referral_record_finalized_payout($1::jsonb)',[JSON.stringify({...receipt,slot:'201'})]),/conflicting/);
  console.log('PASS native: concurrent finalization idempotent; one confirmation audit; conflicting evidence rejected');
  await assert.rejects(claim(a,{...four,balanceSlot:'199',balanceLamports:'999999999'}),/stale/);
  await assert.rejects(q(a,"select public.referral_cancel_payout_batch($1,'fixture','test')",[uuid(8)]),/manual reconciliation/);
  await q(a,"update public.referral_payout_execution_settings set enabled=false");
  await assert.rejects(claim(b,four),/disabled/);
  assert.equal((await q(a,'select bool_and(not commissions_enabled) closed from public.referral_financial_settings')).rows[0].closed,true);
  console.log('PASS native: stale observation and exported-fund release rejected; execution reclosed; commissions stayed disabled');
}finally{
  for(const c of clients.slice(1))await c.end();
  if(admin){if(created)await q(admin,`drop database ${database}`);await admin.end();}
  console.log('PASS cleanup: disposable test database removed; no RPC or hosted database accessed');
}})().catch(e=>{console.error('FAIL native payout concurrency:',e.message);process.exitCode=1;});
