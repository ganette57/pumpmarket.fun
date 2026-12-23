'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),load=require('./helpers/adminSecurityLoader.cjs');
const root=path.resolve(__dirname,'../..');
test('R6 initial release defaults to no commission ingestion, no payout scheduling and no privileged attribution fallback',async()=>{
  const config=load()('lib/referralFinancial/indexer/config.ts');assert.equal(config.referralIndexerMode({}),'DISABLED');
  assert.throws(()=>config.referralIndexerMode({REFERRAL_INDEXER_MODE:'ENABLED'}),/blocked/);
  let touches=0;
  const service=load({mocks:{'@/lib/supabaseServer':{supabaseServer:()=>{touches++;throw Error('Unexpected hosted access');}},
    './config':{...config,referralIndexerMode:()=> 'DISABLED'}}})('lib/referralFinancial/indexer/service.ts');
  assert.equal((await service.processReferralSignature('mainnet-beta','not-read')).status,'disabled');assert.equal(touches,0);
  const cron=JSON.parse(fs.readFileSync(path.join(root,'vercel.json'),'utf8'));
  assert.ok(!cron.crons.some(row=>/referral|payout/.test(row.path)));
  const env=fs.readFileSync(path.join(root,'app/supabase/production/vercel-referral.production.env.example'),'utf8');
  for(const literal of ['REFERRAL_INDEXER_MODE=DISABLED','REFERRAL_PAYOUT_PREPARATION_ENABLED=false','REFERRAL_PAYOUT_EXECUTION_ENABLED=false','REFERRAL_BACKGROUND_ENABLED=false'])assert.ok(env.includes(literal));
  assert.doesNotMatch(env,/^REFERRAL_PAYOUT_TREASURY=.+/m);
  const db=fs.readFileSync(path.join(root,'app/src/lib/referralFinancial/attribution/database.ts'),'utf8');
  assert.ok(db.includes('postgres'));assert.doesNotMatch(db,/VERIFIER_JWT|service_role|createClient/);
});
test('R6 preserves R5.2 application exactly, Admin password is mandatory and financial Admin adds a detached wallet message proof',()=>{
  const auth=fs.readFileSync(path.join(root,'app/src/app/api/admin/auth/route.ts'),'utf8');
  assert.ok(auth.includes('adminAuthConfigured')&&auth.includes('validAdminPassword(password)'));
  // Document the real boundary: legacy Admin login is password auth, not wallet 2FA.
  assert.doesNotMatch(auth,/nacl\.sign|signMessage|verifyAdminWalletProof/);
  const financial=fs.readFileSync(path.join(root,'app/src/lib/referralFinancial/admin/service.ts'),'utf8');
  assert.ok(financial.includes('adminWalletFromRequest')&&financial.includes('verifyAdminWalletProof'));
  assert.doesNotMatch(financial,/verifyPrivyToken|REFERRAL_ADMIN_PRIVY_DIDS/);
  const ui=fs.readFileSync(path.join(root,'app/src/components/admin/AdminReferralsPanel.tsx'),'utf8');
  assert.ok(ui.includes('signMessage')&&ui.includes('Payments / Advanced'));
});
