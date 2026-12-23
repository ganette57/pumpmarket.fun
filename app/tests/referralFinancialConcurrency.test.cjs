// REAL two-backend test. Requires a disposable Unix-socket PostgreSQL server in
// /tmp/funmarket-c221-pg.*; refuses TCP, hosted hosts and other data directories.
// node <this file> /tmp/funmarket-c221-pg.<id> <socket-port> [absolute-psql-path]
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
const [directory, port, executable = '/opt/homebrew/opt/libpq/bin/psql'] = process.argv.slice(2);
assert.match(directory || '', /^\/(?:private\/)?tmp\/funmarket-c221-pg\.[a-zA-Z0-9]+$/);
assert.match(port || '', /^\d{4,5}$/);
assert.ok(path.isAbsolute(executable));
const root = fs.realpathSync(directory);
const database = `referral_c221_${Date.now()}`;
assert.match(database,/^referral_c221_[0-9]+$/);
class Session {
  constructor(db) {
    this.child = spawn(executable,['-X','-qAt','-w','-h',directory,'-p',port,'-U','postgres','-d',db,'-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','pipe']});
    this.error = ''; this.serial = 0; this.pending = null;
    this.child.stderr.on('data',chunk => {this.error += chunk.toString();});
    this.child.stdin.on('error',() => {});
    readline.createInterface({input:this.child.stdout}).on('line',line => {
      if (!this.pending) return;
      if (line === this.pending.marker) {const pending=this.pending;this.pending=null;pending.resolve(pending.lines.join('\n'));}
      else this.pending.lines.push(line);
    });
    this.exited = new Promise(resolve => this.child.on('exit',code => {
      this.ended = true;
      if (this.pending) {this.pending.reject(new Error(this.error || `psql exited ${code}`));this.pending=null;}
      resolve();
    }));
    this.child.on('error',error => {if(this.pending)this.pending.reject(error);});
  }
  query(sql) {
    assert.ok(!this.pending && !this.ended,'session unavailable');
    return new Promise((resolve,reject) => {
      const marker = `__financial_test_${++this.serial}__`;
      this.pending = {marker,resolve,reject,lines:[]};
      this.child.stdin.write(`${sql}\n\\echo ${marker}\n`);
    });
  }
  async close() {if(!this.ended)this.child.stdin.end('\\q\n');await this.exited;}
}
async function localAdmin() {
  const session = new Session('postgres');
  try {
    const data = await session.query('show data_directory;');
    assert.equal(fs.realpathSync(data),path.join(root,'data'),'refusing non-disposable PostgreSQL server');
    return session;
  } catch(error) {await session.close();throw error;}
}
async function blocked(observer,pid) {
  const deadline = Date.now()+2500;
  do {
    const output = await observer.query(`select pg_stat_clear_snapshot();
      select count(*) from pg_stat_activity where pid=${pid} and wait_event_type='Lock' and wait_event='advisory';`);
    if (output.trim().endsWith('1')) return;
    await new Promise(resolve => setTimeout(resolve,20));
  } while(Date.now()<deadline);
  throw new Error('second independent backend did not actually wait on the wallet advisory lock');
}
const migrations = [
  'migrations/20261015_referral_financial_foundation.sql',
  'migrations/20261017_referral_payout_audit_append_only.sql',
  'tests/20261015_referral_financial_foundation_test.sql',
  'migrations/20261017_referral_indexer_foundation.sql',
  'tests/20261017_referral_indexer_foundation_test.sql',
  'migrations/20261018_referral_identity_attribution.sql',
  'tests/20261018_referral_identity_attribution_test.sql',
];
const sqlRoot = path.resolve(__dirname,'../supabase');
const program = 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ';
const referrer = 'A'.repeat(32);
function insert(wallet,signature) {
  return `select public.referral_insert_verified_commission('devnet','${program}','${signature}',0,'platform',
    '${referrer}','${wallet}','test-market','test-creator',true,100,211,
    (select eligible_at+interval '1 microsecond' from public.referral_wallet_eligibility where cluster='devnet' and wallet='${wallet}'));`;
}
function revoke(wallet,did) {
  return `select public.referral_attribution_command('revoke_wallet',jsonb_build_object('did','${did}','wallet','${wallet}'));`;
}
function denied(sql,code = 'insufficient_privilege') {
  return `do $check$ begin ${sql.replace(/^select /,'perform ')} raise exception 'ineligible commission accepted';
    exception when ${code} then null; end $check$;`;
}
let a,b,created=false;
(async () => {
  let admin = await localAdmin();
  try {
    await admin.query(`do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
      if not exists(select 1 from pg_roles where rolname='authenticator') then create role authenticator noinherit; end if;
    end $$;
    create database ${database};`);
    created=true;
  } finally {await admin.close();}
  a = new Session(database); b = new Session(database);
  const pidA = Number(await a.query("set statement_timeout='8s'; select pg_backend_pid();"));
  const pidB = Number(await b.query("set statement_timeout='8s'; select pg_backend_pid();"));
  assert.ok(Number.isInteger(pidA) && Number.isInteger(pidB) && pidA!==pidB);
  await a.query('grant usage on schema public to anon,authenticated,service_role;');
  for (const file of migrations) {await a.query(fs.readFileSync(path.join(sqlRoot,file),'utf8'));console.log(`PASS (native PostgreSQL): ${file}`);}
  await a.query(`select public.referral_attribution_command('enroll',jsonb_build_object('did','did:privy:race-referrer',
    'wallet','${referrer}','code',repeat('a',32),'environment','local-test'));
    select public.referral_attribution_command('capture',jsonb_build_object('code',repeat('a',32),'token_hash',repeat('1',64)));
    update public.referral_attribution_clusters set expected_genesis='test-devnet' where cluster='devnet';`);
  async function fixture(letter,index) {
    const wallet = letter.repeat(32), did = `did:privy:race-${index}`;
    await a.query(`select public.referral_attribution_command('enroll',jsonb_build_object('did','${did}',
      'wallet','${wallet}','code',repeat('${index}',32),'environment','local-test','capture_hash',repeat('1',64)));
      select public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did','${did}','wallet','${wallet}','cluster','devnet'));
      select public.referral_attribution_command('observe_head',jsonb_build_object('did','${did}',
        'id',(select id from public.referral_wallet_eligibility where wallet='${wallet}'),'head','200','genesis','test-devnet'));
      select public.referral_attribution_command('open_eligibility',jsonb_build_object('did','${did}',
        'id',(select id from public.referral_wallet_eligibility where wallet='${wallet}'),'finalized_slot','210','genesis','test-devnet'));
      -- Fake settings ONLY inside this disposable database; never product activation.
      update public.referral_financial_settings set commissions_enabled=true,activation_slot=100,
        activation_at=clock_timestamp()-interval '1 day' where cluster='devnet';`);
    return {wallet,did};
  }
  let f = await fixture('B','2');
  await a.query('begin;');
  const id = await a.query(insert(f.wallet,'commission-first'));
  await b.query('begin;');
  let pending = b.query(revoke(f.wallet,f.did)); pending.catch(()=>{});
  await blocked(a,pidB); await a.query('commit;'); await pending; await b.query('commit;');
  assert.equal(await a.query(insert(f.wallet,'commission-first')),id,'exact replay changed the historical commission');
  await a.query(denied(insert(f.wallet,'after-closure')));
  assert.equal(await a.query("select count(*) from public.referral_commissions where trade_signature='commission-first';"),'1');
  console.log('PASS: commission-first blocks revocation; committed commission preserved; no later accrual');

  f = await fixture('C','3');
  await b.query('begin;'); await b.query(revoke(f.wallet,f.did)); await a.query('begin;');
  pending = a.query(denied(insert(f.wallet,'revocation-first'))); pending.catch(()=>{});
  await blocked(b,pidA); await b.query('commit;'); await pending; await a.query('commit;');
  assert.equal(await a.query("select count(*) from public.referral_commissions where trade_signature='revocation-first';"),'0');
  console.log('PASS: revocation-first blocks commission; fresh post-wait snapshot denies accrual');

  f = await fixture('D','4');
  await b.query('begin;'); await b.query(revoke(f.wallet,f.did)); await a.query('begin;');
  pending = a.query(insert(f.wallet,'revocation-rolled-back')); pending.catch(()=>{});
  await blocked(b,pidA); await b.query('rollback;'); await pending; await a.query('commit;');
  assert.equal(await a.query(`select count(*) from public.referral_wallet_proofs where wallet='${f.wallet}' and revoked_at is null;`),'1');
  console.log('PASS: rolled-back revocation releases lock without closing eligibility');

  f = await fixture('E','5');
  await a.query('begin;'); await a.query(insert(f.wallet,'commission-rolled-back')); await b.query('begin;');
  pending = b.query(revoke(f.wallet,f.did)); pending.catch(()=>{});
  await blocked(a,pidB); await a.query('rollback;'); await pending; await b.query('commit;');
  assert.equal(await a.query("select count(*) from public.referral_commissions where trade_signature='commission-rolled-back';"),'0');
  console.log('PASS: rolled-back commission leaves no accrual; revocation completes');

  f = await fixture('F','6');
  await a.query('begin isolation level repeatable read;');
  await a.query(denied(insert(f.wallet,'unsafe-isolation'),'invalid_transaction_state')); await a.query('commit;');
  assert.equal(await a.query("select count(*) from public.referral_commissions where trade_signature='unsafe-isolation';"),'0');
  await a.query('update public.referral_financial_settings set commissions_enabled=false;');
  assert.equal(await a.query('select bool_and(not commissions_enabled) from public.referral_financial_settings;'),'t');
  console.log(`PASS: non-READ-COMMITTED accrual fails closed; two independent backends ${pidA}/${pidB}; local settings disabled`);
})().catch(error => {console.error(error);process.exitCode=1;}).finally(async () => {
  if(a)await a.close(); if(b)await b.close();
  if(created) {
    const admin = await localAdmin();
    try {await admin.query(`drop database ${database};`);console.log('PASS: disposable concurrency database removed; no persistent fixture data');}
    finally {await admin.close();}
  }
});
