'use strict';
// No socket, private-file read, secret output or second connection mechanism.
// Node --env-file is responsible for operator-managed configuration.
const fs = require('node:fs'), path = require('node:path');
function validateLocalConfiguration() {
  if (process.env.NODE_OPTIONS || process.env.NODE_DEBUG || process.env.DEBUG) throw Error('unsafe debug configuration');
  const ts = require('typescript'), cache = new Map();
  const base = path.resolve(__dirname, '../src/lib/referralFinancial/attribution');
  function load(name) {
    if (!['security.ts', 'postgres.ts', '../deployment.ts'].includes(name)) throw Error('unsupported local module');
    if (cache.has(name)) return cache.get(name);
    const module = {exports:{}};
    const code = ts.transpileModule(fs.readFileSync(path.join(base,name),'utf8'), {
      compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true},
    }).outputText;
    new Function('require','module','exports',code)(dependency => {
      if (dependency === 'server-only') return {};
      if (dependency === './security') return load('security.ts');
      if (dependency === '../deployment') return load('../deployment.ts');
      if (dependency.startsWith('.')) throw Error('unsupported local module');
      return require(dependency);
    },module,module.exports);
    cache.set(name,module.exports);return module.exports;
  }
  const security=load('security.ts');
  if (security.financialOrigin() !== security.LOCAL_FINANCIAL_ORIGIN) throw Error('localhost required');
  security.requireFinancialJourney();security.financialEnvironment();
  // Configuration validation ONLY. No pool, connect(), or command() invocation.
  const config=load('postgres.ts').financialPostgresConfig();
  if (config.login !== 'referral_financial_login_a') throw Error('approved DEV login required');
}
if (require.main === module) {
  try {
    if (process.argv.slice(2).some(arg=>arg!=='--check-only')) throw Error('invalid argument');
    validateLocalConfiguration();
    console.log('PASS: static localhost / DEV / devnet / disabled indexer / dedicated TLS configuration (no connection)');
    if (!process.argv.includes('--check-only')) {
      const child=require('node:child_process').spawn(process.execPath,
        [require.resolve('next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port','3000'],
        {cwd:path.resolve(__dirname,'..'),env:process.env,stdio:'inherit'});
      child.on('error',()=>{console.error('Local server could not start');process.exitCode=1;});
      child.on('exit',(code)=>{process.exitCode=code ?? 1;});
    }
  } catch { console.error('FAIL: local financial configuration; no connection attempted. Check the documented variable names privately.');process.exitCode=1; }
}
module.exports={validateLocalConfiguration};
