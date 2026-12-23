// Offline CLI/configuration checks. Only synthetic inputs and a public root CA.
const assert=require('node:assert/strict'),path=require('node:path'),tls=require('node:tls');
const {spawnSync}=require('node:child_process'),{X509Certificate}=require('node:crypto');
const ca=tls.rootCertificates.find(pem=>{const c=new X509Certificate(pem);return c.ca&&Date.parse(c.validFrom)<=Date.now()&&Date.parse(c.validTo)>Date.now();});
const script=path.resolve(__dirname,'../scripts/referral-financial-local.cjs');
const env={NODE_ENV:'development',REFERRAL_ATTRIBUTION_UI_ENABLED:'true',REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED:'true',
  REFERRAL_ATTRIBUTION_ORIGIN:'http://localhost:3000',REFERRAL_ATTRIBUTION_ENVIRONMENT:'local-cli-fixture',
  REFERRAL_ATTRIBUTION_CLUSTER:'devnet',NEXT_PUBLIC_SOLANA_CLUSTER:'devnet',REFERRAL_INDEXER_MODE:'DISABLED',
  NEXT_PUBLIC_SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',SUPABASE_URL:'https://gvdgsulnogkmtdbwftcs.supabase.co',
  NEXT_PUBLIC_SOLANA_RPC:'https://api.devnet.solana.com',REFERRAL_SOLANA_RPC_DEVNET:'https://api.devnet.solana.com',REFERRAL_SOLANA_GENESIS_DEVNET:'offline-fixture-genesis',
  REFERRAL_PG_PROJECT_REF:'gvdgsulnogkmtdbwftcs',REFERRAL_PG_HOST:'aws-0-test.pooler.supabase.com',REFERRAL_PG_PORT:'6543',
  REFERRAL_PG_DATABASE:'postgres',REFERRAL_PG_USER:'referral_financial_login_a.gvdgsulnogkmtdbwftcs',
  REFERRAL_PG_PASSWORD:'NOT-A-CREDENTIAL-OFFLINE-PLACEHOLDER',REFERRAL_PG_CA_CERT:ca};
const run=overrides=>spawnSync(process.execPath,[script,'--check-only'],{env:{...env,...overrides},encoding:'utf8'});
const ok=run({});assert.equal(ok.status,0,ok.stderr);assert.match(ok.stdout,/no connection/);
for(const override of [{NODE_ENV:'production'},{VERCEL:'1'},{CI:'true'},
  {REFERRAL_PG_USER:'postgres.gvdgsulnogkmtdbwftcs'}, {REFERRAL_PG_USER:'referral_financial_login_b.gvdgsulnogkmtdbwftcs'},
  {REFERRAL_PG_PASSWORD:''},{REFERRAL_PG_CA_CERT:''},{REFERRAL_PG_PROJECT_REF:'wrong-project'},
  {REFERRAL_INDEXER_MODE:'ACTIVE'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'},
  {REFERRAL_ATTRIBUTION_UI_ENABLED:'false'},{NEXT_PUBLIC_SUPABASE_URL:'https://wrong.supabase.co'}]) {
  const failure=run(override);assert.equal(failure.status,1);assert.match(failure.stderr,/FAIL: local financial configuration/);
  assert.ok(!failure.stderr.includes(env.REFERRAL_PG_PASSWORD));assert.ok(!failure.stderr.includes('BEGIN CERTIFICATE'));
  assert.ok(!failure.stderr.includes('pooler.supabase.com'));assert.equal(failure.stdout,'');
}
console.log('PASS: local launcher validates real adapter configuration offline; PROD/deployed/admin/missing config fail closed without secret output or connection');
