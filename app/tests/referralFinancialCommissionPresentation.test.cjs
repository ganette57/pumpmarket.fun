'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const present=require('./helpers/adminSecurityLoader.cjs')()('lib/referralFinancial/journey/commissionPresentation.ts').commissionPresentation;
const row={cluster:'devnet',grossLamports:'830455000',eligiblePlatformFeeLamports:'8304550',verifiedCreatorFeeLamports:'0',
  estimatedCommissionLamports:'2491365',recordedCommissionLamports:'0',commissionStatuses:[],commissionsEnabled:false};
test('30% exact verified fee estimate, not volume, not unclaimed creator fees and never a retroactive ledger credit',()=>{
  assert.deepEqual(present(row),{estimated:'2491365',recorded:'0',status:'DEV test — commissions disabled'});
  assert.equal(present({...row,grossLamports:'999999999999999999999',creatorFeeLamports:'16609100'}).estimated,'2491365');
  for(const change of [{eligiblePlatformFeeLamports:null},{verifiedCreatorFeeLamports:undefined},{estimatedCommissionLamports:'2491366'},
    {estimatedCommissionLamports:'0.002491365'},{estimatedCommissionLamports:undefined}])assert.equal(present({...row,...change}).estimated,null);
  assert.equal(present({...row,eligiblePlatformFeeLamports:'1',verifiedCreatorFeeLamports:'3',estimatedCommissionLamports:'0'}).estimated,'0');
  assert.equal(present({...row,recordedCommissionLamports:'2491365',commissionStatuses:['available']}).status,'Available');
  assert.equal(present({...row,recordedCommissionLamports:'2491365',commissionStatuses:['paid']}).status,'Paid');
  assert.match(present({...row,commissionStatuses:['pending']}).status,/awaiting fee verification/);
  const source=fs.readFileSync(path.resolve(__dirname,'../src/lib/referralFinancial/journey/commissionPresentation.ts'),'utf8');
  assert.doesNotMatch(source,/fetch\(|\.rpc\(|Number\(/);
});
test('Recent activity closed by default; details, security and advanced payment controls preserved',()=>{
  const root=path.resolve(__dirname,'../src/components');
  const user=fs.readFileSync(path.join(root,'referralFinancial/FinancialReferralHistory.tsx'),'utf8');
  assert.match(user,/<details[^>]*><summary[^>]*>Recent activity/);assert.doesNotMatch(user,/<details[^>]*\sopen/);
  for(const text of ['Commission history','Payments received','Account security'])assert.ok(user.includes(text));
  const admin=fs.readFileSync(path.join(root,'admin/AdminReferralsPanel.tsx'),'utf8');
  for(const text of ['View details','Estimated commissions:','Recorded:','Transactions','Payments / Advanced','Export unsigned payment','Reconcile finalized receipt'])assert.ok(admin.includes(text));
});
