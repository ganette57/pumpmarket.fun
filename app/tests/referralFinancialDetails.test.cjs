'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),React=require('react');
const {renderToStaticMarkup}=require('react-dom/server'),load=require('./helpers/adminSecurityLoader.cjs');
const root=path.resolve(__dirname,'../src');
function component() {
  const file=path.join(root,'components/referralFinancial/VerifiedActivityList.tsx'),mod={exports:{}};
  const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  new Function('require','module','exports',source)(name=>name.includes('journey/')?load()(name.includes('commissionPresentation')?'lib/referralFinancial/journey/commissionPresentation.ts':'lib/referralFinancial/journey/client.ts'):require(name),mod,mod.exports);return mod.exports;
}
test('compact activity uses exact verified SOL, explicit BUY cost/SELL proceeds, separate estimates and ledger amounts, cluster Explorer',()=>{
  const View=component().default;
  const rows=Array.from({length:4},(_,i)=>({id:String(i),signature:'signature-'+i,cluster:'devnet',isBuy:i!==1,date:'2026-11-04T18:31:00Z',
    marketName:'France vs Portugal <script>',grossLamports:'100000099',platformFeeLamports:'1000000',creatorFeeLamports:'2000001',commissionLamports:'0',pendingCommissionLamports:'0',
    eligiblePlatformFeeLamports:'1000000',verifiedCreatorFeeLamports:'0',estimatedCommissionLamports:'300000',recordedCommissionLamports:'0',commissionStatuses:[],commissionsEnabled:false}));
  const html=renderToStaticMarkup(React.createElement(View,{rows,count:'4'}));
  assert.match(html,/4 verified transactions/);assert.match(html,/0\.100000099 SOL/);assert.match(html,/gross proceeds before fees/);
  assert.match(html,/0\.1030001 SOL/);assert.match(html,/0\.097000098 SOL/);
  assert.match(html,/Recorded commission: 0 SOL/);assert.match(html,/Show more/);assert.doesNotMatch(html,/signature-3|<script>/);
  assert.match(html,/France vs Portugal &lt;script&gt;/);assert.match(html,/cluster=devnet/);assert.match(html,/dateTime="2026-11-04T18:31:00Z"/i);
  const unknown=renderToStaticMarkup(React.createElement(View,{rows:[{id:'legacy',signature:'legacy',cluster:'mainnet-beta',isBuy:false,date:rows[0].date}]}));
  assert.match(unknown,/Amount unavailable/);assert.match(unknown,/Recorded commission: Not available/);assert.match(unknown,/cluster=mainnet-beta/);
  assert.match(html,/0\.0003 SOL estimated/);assert.match(html,/DEV test — commissions disabled/);
  assert.ok(!/<details[^>]*\sopen/.test(html));
});
test('presentation and authentication retain Privy reads, one-off ownership messages, external Admin proof and explicit separate treasury broadcast',()=>{
  const admin=fs.readFileSync(path.join(root,'components/admin/AdminReferralsPanel.tsx'),'utf8');
  for(const value of ['Referrers','Referred users','Active traders','Commissions generated','Commissions paid','View details','Transactions','Payments / Advanced'])assert.ok(admin.includes(value));
  assert.ok(admin.indexOf('Payments / Advanced')<admin.indexOf('Ledger filters'));
  assert.ok(admin.includes('signMessage'));assert.ok(!admin.includes('usePrivy'));
  assert.ok(admin.includes('proofSignature')&&admin.includes('BROADCAST_APPROVED_REFERRAL_PAYMENT'));
  const provider=fs.readFileSync(path.join(root,'components/referralFinancial/FinancialReferralProvider.tsx'),'utf8');
  assert.doesNotMatch(provider,/signTransaction|sendRawTransaction|signMessage\(/);
  assert.ok(fs.readFileSync(path.join(root,'components/referralFinancial/FinancialReferralPanel.tsx'),'utf8').includes('signMessage'));
});
