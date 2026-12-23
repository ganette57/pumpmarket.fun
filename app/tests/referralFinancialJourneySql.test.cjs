// Local WASM PostgreSQL only. Supply an existing absolute PGlite module, never a DSN.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const engine=process.argv[2];
if(!engine || !path.isAbsolute(engine) || !engine.endsWith('/dist/index.cjs')) throw Error('Provide an existing local PGlite module path');
const {PGlite}=require(engine);
const root=path.resolve(__dirname,'../supabase');
(async()=>{
  const db=new PGlite();
  try {
    await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create role authenticator noinherit;
      alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
      alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;`);
    for(const file of [
      'migrations/20261015_referral_financial_foundation.sql','migrations/20261017_referral_payout_audit_append_only.sql',
      'tests/20261015_referral_financial_foundation_test.sql','migrations/20261017_referral_indexer_foundation.sql',
      'tests/20261017_referral_indexer_foundation_test.sql','migrations/20261018_referral_identity_attribution.sql',
      'tests/20261018_referral_identity_attribution_test.sql','migrations/20261031_referral_user_journey.sql',
      'tests/20261031_referral_user_journey_test.sql',
    ]) { await db.exec(fs.readFileSync(path.join(root,file),'utf8'));console.log('PASS:',file); }
    assert.equal((await db.query('select count(*)::int n from public.referral_financial_origins')).rows[0].n,0);
    assert.equal((await db.query('select count(*)::int n from public.referral_financial_identities')).rows[0].n,0);
    assert.equal((await db.query('select bool_and(not commissions_enabled) disabled from public.referral_financial_settings')).rows[0].disabled,true);
    console.log('PASS: tests rolled back, origin unconfigured, commissions disabled');
    const localhostMigration=fs.readFileSync(path.join(root,'migrations/20261101_referral_localhost_dev.sql'),'utf8');
    await assert.rejects(db.exec(localhostMigration),/explicit DEV project approval required/);
    await db.exec('rollback;');
    // Operator confirmation substitution ONLY in the private local engine.
    await db.exec(localhostMigration.replace('approved_project text := null',"approved_project text := 'gvdgsulnogkmtdbwftcs'"));
    await db.exec(fs.readFileSync(path.join(root,'tests/20261101_referral_localhost_dev_test.sql'),'utf8'));
    assert.equal((await db.query('select count(*)::int n from public.referral_financial_origins')).rows[0].n,0);
    console.log('PASS: localhost additive migration, fail-closed approval, challenge, isolated privileges and test rollback');
    const localConfig=fs.readFileSync(path.join(root,'reviews/20261101_referral_localhost_configuration.sql'),'utf8');
    await assert.rejects(db.exec(localConfig),/explicit DEV environment/);await db.exec('rollback;');
    await db.exec("update public.referral_attribution_clusters set expected_genesis='local-config-fixture' where cluster='devnet'");
    await db.exec(localConfig.replace('approved_project text := null',"approved_project text := 'gvdgsulnogkmtdbwftcs'")
      .replace('approved_environment text := null',"approved_environment text := 'localhost-test'")
      .replace('independently_verified_genesis text := null',"independently_verified_genesis text := 'local-config-fixture'"));
    // A rejected BEFORE trigger never stores an enabled state, even locally.
    await assert.rejects(db.exec("update public.referral_financial_settings set commissions_enabled=true where cluster='devnet'"),/remove localhost/);
    assert.equal((await db.query('select bool_and(not commissions_enabled) disabled from public.referral_financial_settings')).rows[0].disabled,true);
    await db.exec(fs.readFileSync(path.join(root,'tests/20261101_referral_localhost_dev_test.sql'),'utf8'));
    await db.exec("delete from public.referral_financial_origins where environment='localhost-test';update public.referral_attribution_clusters set expected_genesis=null where cluster='devnet'");
    console.log('PASS: manual configuration script syntax, explicit authorization, activation rejected before write and SQL test rerunnable');
    // Monetary dashboard fixtures exist ONLY in this private in-memory engine.
    // The attribution INSERT guard is temporarily bypassed here to seed historical
    // ledger states without enabling commissions; never run this fixture on DEV.
    await db.exec(`begin;
      insert into public.referral_financial_origins(environment,origin) values('amount-test','https://amount-test.example.test');
      insert into public.referral_financial_identities(did,environment) values('did:privy:amount-a','amount-test'),('did:privy:amount-b','amount-test');
      insert into public.referral_financial_wallets(wallet,did) values(repeat('A',32),'did:privy:amount-a'),(repeat('B',32),'did:privy:amount-b');
      alter table public.referral_commissions disable trigger referral_commission_attribution_guard;
      insert into public.referral_payout_batches(id,cluster,period_start,period_end,scheduled_payout_date,minimum_payout_lamports,created_by)
      values('00000000-0000-4000-8000-000000000001','devnet','2026-10-26 00:00:00+00','2026-11-02 00:00:00+00','2026-11-02',10000000,'local-fixture');
      insert into public.referral_payouts(id,batch_id,referrer_wallet,amount_lamports,status,transaction_signature,blockhash,last_valid_block_height,confirmation_slot,confirmed_at,attempt_count)
      values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',repeat('A',32),120,'confirmed','local-signature','local-blockhash',1,1,now(),1);
      insert into public.referral_commissions(cluster,program_id,trade_signature,event_index,fee_source,referrer_wallet,referred_wallet,market_address,market_creator,is_official,is_buy,
        eligible_fee_lamports,commission_bps,commission_lamports,status,trade_slot,trade_finalized_at,settled_at,payout_id)
      select 'devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ','local-amount-'||row_number() over(),0,'platform',referrer,repeat('C',32),'local-market','local-creator',false,true,
        fee,3000,(fee::numeric*3000/10000)::bigint,state,1,now(),now(),payout from (values
          (repeat('A',32),900719925474099300::bigint,'pending',null::uuid),
          (repeat('A',32),100::bigint,'available',null::uuid),
          (repeat('A',32),200::bigint,'reserved','00000000-0000-4000-8000-000000000002'::uuid),
          (repeat('B',32),300::bigint,'available',null::uuid)) f(referrer,fee,state,payout);
      alter table public.referral_commissions enable trigger referral_commission_attribution_guard;`);
    const ctx={environment:'amount-test',origin:'https://amount-test.example.test',cluster:'devnet'};
    const a=(await db.query("select public.referral_attribution_command('summary',$1::jsonb) value",[JSON.stringify({...ctx,did:'did:privy:amount-a'})])).rows[0].value;
    assert.equal(a.pendingLamports,'270215977642229790');assert.equal(a.availableLamports,'30');assert.equal(a.reservedLamports,'60');assert.equal(a.confirmedPayoutLamports,'120');
    const b=(await db.query("select public.referral_attribution_command('summary',$1::jsonb) value",[JSON.stringify({...ctx,did:'did:privy:amount-b'})])).rows[0].value;
    assert.equal(b.pendingLamports,'0');assert.equal(b.availableLamports,'90');assert.equal(b.reservedLamports,'0');assert.equal(b.confirmedPayoutLamports,'0');
    assert.equal(a.commissionsEnabled,false);
    await db.exec('rollback;');
    assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,0);
    console.log('PASS: exact large lamport amounts, separate pending/available/reserved/confirmed totals, identity isolation and fixture rollback');
    const manualMigration=fs.readFileSync(path.join(root,'migrations/20261102_referral_devnet_manual_buy.sql'),'utf8');
    await assert.rejects(db.exec(manualMigration),/explicit DEV project approval required/);await db.exec('rollback;');
    await db.exec(manualMigration.replace('approved_project text := null',"approved_project text := 'gvdgsulnogkmtdbwftcs'"));
    await db.exec(fs.readFileSync(path.join(root,'tests/20261102_referral_devnet_manual_buy_test.sql'),'utf8'));
    assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,0);
    assert.equal((await db.query('select bool_and(not commissions_enabled) disabled from public.referral_financial_settings')).rows[0].disabled,true);
    console.log('PASS: CLOSED manual DEVNET migration, real RPC/eligibility/commission/summary SQL integration, exact 30%, replay UUID, signature/expiry/mainnet denial and rollback');
    const reportingMigration=fs.readFileSync(path.join(root,'migrations/20261103_referral_reporting_admin.sql'),'utf8');
    const commandBeforeReporting=(await db.query("select pg_get_functiondef('public.referral_attribution_command(text,jsonb)'::regprocedure) definition")).rows[0].definition;
    await assert.rejects(db.exec(reportingMigration),/explicit DEV project approval required/);await db.exec('rollback;');
    await db.exec(reportingMigration.replace('approved_project text:=null',"approved_project text:='gvdgsulnogkmtdbwftcs'"));
    await db.exec(fs.readFileSync(path.join(root,'tests/20261103_referral_reporting_admin_test.sql'),'utf8'));
    console.log('PASS: additive reporting migration, exact verifier boundary, DEV admin only, immutable audit, no payment action and rollback');
    // One continuous synthetic pipeline: configured archival fallback -> real
    // Anchor decoder -> SQL resolver -> core -> actual guarded commission RPC
    // -> authenticated summary. No direct ledger INSERT or disabled trigger.
    const fixture=require('./referralFinancialRpcFallback.test.cjs');
    const previous=Object.fromEntries(Object.keys(fixture.variables).map(key=>[key,process.env[key]]));
    Object.assign(process.env,fixture.variables);
    await db.exec('begin;');
    try {
      const context={environment:'pipeline-fixture',origin:'https://pipeline.example.test',cluster:'devnet'};
      const cmd=async(action,input)=>(await db.query('select public.referral_attribution_command($1,$2::jsonb) value',
        [action,JSON.stringify({...context,...input})])).rows[0].value;
      const referrer=fixture.key(6).toBase58(),buyer=fixture.trader.toBase58();
      await db.query('insert into public.referral_financial_origins(environment,origin) values($1,$2)',[context.environment,context.origin]);
      await db.query("update public.referral_attribution_clusters set expected_genesis=$1 where cluster='devnet'",[fixture.GENESIS]);
      await cmd('enroll',{did:'did:privy:pipeline-a',wallet:referrer,code:'a'.repeat(32)});
      await cmd('capture',{code:'a'.repeat(32),token_hash:'1'.repeat(64)});
      await cmd('enroll',{did:'did:privy:pipeline-b',wallet:buyer,code:'b'.repeat(32),capture_hash:'1'.repeat(64)});
      const boundary=await cmd('prepare_eligibility',{did:'did:privy:pipeline-b',wallet:buyer});
      await cmd('observe_head',{did:'did:privy:pipeline-b',id:boundary.id,genesis:fixture.GENESIS,head:'100'});
      await cmd('open_eligibility',{did:'did:privy:pipeline-b',id:boundary.id,genesis:fixture.GENESIS,finalized_slot:'101'});
      await db.query(`insert into public.referral_devnet_manual_gate(singleton,genesis,starts_at,start_slot,expires_at,buyer_wallet,referrer_wallet,signature)
        values(true,$1,clock_timestamp(),102,clock_timestamp()+interval '10 minutes',$2,$3,$4)`,[fixture.GENESIS,buyer,referrer,fixture.SIGNATURE]);
      await db.exec(`update public.referral_financial_settings s set commissions_enabled=true,activation_at=g.starts_at,activation_slot=g.start_slot
        from public.referral_devnet_manual_gate g where s.cluster='devnet'`);
      const body=fixture.transaction();body.blockTime=Math.ceil(Date.now()/1000)+2;
      const scenario=fixture.scenario({'https://archive.invalid':{tx:body}}),tx=await scenario.read();
      const settings=(await db.query("select * from public.referral_financial_settings where cluster='devnet'")).rows[0];
      const core=scenario.load('src/lib/referralFinancial/indexer/core.ts');
      const ids=[];
      const dependencies={
        loadMarket:async()=>({address:fixture.market.toBase58(),genesisHash:fixture.GENESIS,ownerProgramId:fixture.PROGRAM,
          creator:fixture.creator.toBase58(),status:'open',resolved:false,cancelled:false}),
        loadVerifiedAttribution:async wallet=>{
          const row=(await db.query("select * from public.referral_resolve_financial_attribution('devnet',$1)",[wallet])).rows[0];
          return row?{cluster:'devnet',genesisHash:row.eligibility_genesis,eligibilityId:row.eligibility_id,
            referredIdentity:row.referred_did,referrerIdentity:row.referrer_did,referredWallet:row.referred_wallet,
            referrerWallet:row.referrer_wallet,verifiedAt:new Date(row.verified_at),verifiedSlot:BigInt(row.verified_slot),revokedAt:null}:null;
        },
        insertCommission:async input=>{
          ids.push((await db.query(`select public.referral_insert_verified_commission($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) id`,
            [input.cluster,input.programId,input.signature,input.eventIndex,input.feeSource,input.referrerWallet,input.referredWallet,
              input.market,input.marketCreator,input.isBuy,input.eligibleFeeLamports.toString(),input.slot.toString(),input.finalizedAt.toISOString()])).rows[0].id);
        },
        settleCreatorFees:async()=>{throw Error('unexpected claim');},cancelCreatorFees:async()=>{throw Error('unexpected cancellation');},
      };
      const processContext={mode:'ENABLED',cluster:'devnet',expectedGenesis:fixture.GENESIS,programId:fixture.PROGRAM,
        platformWallet:fixture.treasury.toBase58(),officialCreatorWallets:new Set(),settings:{commissionsEnabled:settings.commissions_enabled,
          activationAt:new Date(settings.activation_at),activationSlot:BigInt(settings.activation_slot),commissionBps:settings.commission_bps}};
      assert.equal((await core.processVerifiedTransaction(processContext,tx,dependencies)).status,'processed');
      assert.equal((await core.processVerifiedTransaction(processContext,tx,dependencies)).status,'processed');
      assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
      assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,1);
      assert.equal((await cmd('summary',{did:'did:privy:pipeline-a'})).availableLamports,'300000');
      assert.equal((await cmd('summary',{did:'did:privy:pipeline-b'})).availableLamports,'0');
      const summaryA=await cmd('summary',{did:'did:privy:pipeline-a'});
      assert.equal(summaryA.generatedLamports,'300000');assert.equal(summaryA.activeTraders,'1');
      assert.equal(summaryA.commissionHistory.length,1);assert.equal(summaryA.commissionHistory[0].id,ids[0]);
      assert.deepEqual((await cmd('summary',{did:'did:privy:pipeline-b'})).commissionHistory,[]);
      const admin=async(action,input={})=>(await db.query('select public.referral_financial_admin_command($1,$2::jsonb,$3) value',
        [action,JSON.stringify({cluster:'devnet',...input}),'did:privy:pipeline-admin'])).rows[0].value;
      let overview=await admin('overview');
      assert.equal(overview.totals.generatedLamports,summaryA.generatedLamports);
      assert.equal(overview.commissions[0].id,summaryA.commissionHistory[0].id);assert.equal(overview.activeTraders,'1');
      await db.exec("update public.referral_financial_settings set commissions_enabled=false where cluster='devnet';delete from public.referral_devnet_manual_gate;");
      // Wait only for the deliberately future synthetic block timestamp from
      // this fixture. No clock manipulation, changed boundary or disabled guard.
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,body.blockTime*1000-Date.now()+10)));
      await admin('set_minimum',{minimumLamports:'100000'});
      await db.exec("savepoint review_flag;");
      await db.query('insert into public.referral_financial_review_flags(did,reason) values($1,$2)',['did:privy:pipeline-b','local test review']);
      assert.equal((await admin('overview')).totals.blockedLamports,'300000');
      await db.exec('savepoint blocked_preparation;');
      await assert.rejects(admin('prepare',{cutoff:new Date().toISOString()}),/blocked commissions/);
      await db.exec('rollback to savepoint blocked_preparation;rollback to savepoint review_flag;');
      const prepared=await admin('prepare',{cutoff:new Date().toISOString()});
      assert.equal(prepared.paymentExecuted,false);assert.ok(prepared.batchId);
      assert.equal((await cmd('summary',{did:'did:privy:pipeline-a'})).reservedLamports,'300000');
      assert.equal((await cmd('summary',{did:'did:privy:pipeline-a'})).confirmedPayoutLamports,'0');
      await db.exec('savepoint approval_review;');
      await db.query('insert into public.referral_financial_review_flags(did,reason) values($1,$2)',['did:privy:pipeline-a','local approval block']);
      await db.exec('savepoint blocked_approval;');
      await assert.rejects(admin('approve',{batchId:prepared.batchId}),/blocked batch/);
      await db.exec('rollback to savepoint blocked_approval;rollback to savepoint approval_review;');
      await admin('approve',{batchId:prepared.batchId});
      overview=await admin('overview');assert.equal(overview.batches[0].status,'approved');
      assert.equal(overview.batches[0].beneficiaries[0].status,'approved');
      assert.equal(overview.totals.paidLamports,'0');assert.equal(overview.batches[0].beneficiaries[0].signature,null);
      await admin('reject',{batchId:prepared.batchId,reason:'Local preparation test only — no payment'});
      assert.equal((await cmd('summary',{did:'did:privy:pipeline-a'})).availableLamports,'300000');
      assert.equal((await admin('overview')).batches[0].status,'cancelled');
      assert.equal((await db.query("select count(*)::int n from public.referral_payouts where status='confirmed'")).rows[0].n,0);
      const historyRollback=fs.readFileSync(path.join(root,'reviews/20261103_referral_reporting_rollback.sql'),'utf8')
        .replace('approved_project text:=null',"approved_project text:='gvdgsulnogkmtdbwftcs'");
      await db.exec('savepoint preserve_decisions;');
      await assert.rejects(db.exec(historyRollback.match(/do \$guard\$[\s\S]*?\$guard\$;/)[0]),/preserve financial history/);
      await db.exec('rollback to savepoint preserve_decisions;');
      console.log('PASS: same commission in user/admin reports, identity isolation, review-blocked prepare/approval, reserve/approve/reject/release workflow and zero confirmed payments');
      assert.equal((await db.query('select count(*)::int n from public.referral_payouts')).rows[0].n,1);
    } finally {
      await db.exec('rollback;');
      for(const [key,value]of Object.entries(previous))value===undefined?delete process.env[key]:process.env[key]=value;
    }
    assert.equal((await db.query('select count(*)::int n from public.referral_commissions')).rows[0].n,0);
    console.log('PASS: continuous fallback/IDL/core/SQL resolver/guarded insert/summary pipeline, 300000 lamports, same UUID on replay, no executed payment and full rollback');
    const review=name=>fs.readFileSync(path.join(root,'reviews/20261102_referral_devnet_manual_'+name+'.sql'),'utf8');
    for(const name of ['open','signature','close','rollback']) {
      await assert.rejects(db.exec(review(name)),/explicit DEV/);await db.exec('rollback;');
    }
    // Exercise the actual operator scripts using ONLY local synthetic wallets
    // and pins. Keep their commits inside one test rollback by removing wrappers.
    await db.exec(fs.readFileSync(path.join(root,'tests/20261102_referral_devnet_manual_buy_test.sql'),'utf8').replace(/rollback;\s*$/,''));
    const prepared=name=>review(name).replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'')
      .replace('approved_project text := null',"approved_project text := 'gvdgsulnogkmtdbwftcs'");
    await db.exec(prepared('close'));
    await db.exec(prepared('open').replace('buyer text := null',"buyer text := repeat('B',32)")
      .replace('referrer text := null',"referrer text := repeat('A',32)")
      .replace('independently_verified_genesis text := null',"independently_verified_genesis text := 'manual-buy-genesis'")
      .replace('fresh_finalized_slot bigint := null','fresh_finalized_slot bigint := 104'));
    const approval=prepared('signature').replace('approved_signature text := null',"approved_signature text := repeat('s',88)");
    await db.exec(approval);await db.exec(approval);
    await db.exec(prepared('close'));await db.exec(prepared('rollback'));
    assert.equal((await db.query("select encode(sha256(convert_to(prosrc,'UTF8')),'hex') hash from pg_proc where oid='public.referral_localhost_activation_guard()'::regprocedure")).rows[0].hash,
      '14541932677e3bd6947e2723be8d188fbd6016696047ddd4f798489e50366847');
    assert.equal((await db.query("select count(*)::int n from public.referral_commissions where trade_signature=repeat('s',88)")).rows[0].n,1);
    await db.exec('rollback;');
    console.log('PASS: OPEN/signature/CLOSE/guarded schema rollback scripts, owner approval, exact baseline restoration and retained commission history');
    const postflight=await db.exec(fs.readFileSync(path.join(root,'reviews/20261103_referral_reporting_postflight.sql'),'utf8'));
    const reportingChecks=postflight.find(result=>result.rows?.[0]?.financial_reporting_checks)?.rows[0].financial_reporting_checks;
    assert.ok(reportingChecks);assert.ok(Object.values(reportingChecks).every(value=>value===true));
    const reportingRollback=fs.readFileSync(path.join(root,'reviews/20261103_referral_reporting_rollback.sql'),'utf8');
    await assert.rejects(db.exec(reportingRollback),/explicit DEV project approval required/);await db.exec('rollback;');
    await db.exec(reportingRollback.replace('approved_project text:=null',"approved_project text:='gvdgsulnogkmtdbwftcs'"));
    assert.equal((await db.query("select pg_get_functiondef('public.referral_attribution_command(text,jsonb)'::regprocedure) definition")).rows[0].definition,commandBeforeReporting);
    assert.equal((await db.query("select has_function_privilege('referral_attribution_verifier','public.referral_attribution_command(text,jsonb)','EXECUTE') allowed")).rows[0].allowed,true);
    console.log('PASS: reporting read-only postflight and hash-guarded rollback restore exact installed command definition and verifier capability');
  } finally { await db.close(); }
})().catch(error=>{console.error(error.message,error.where||'');process.exitCode=1;});
