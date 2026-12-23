'use strict';
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const root=path.resolve(__dirname,'../../src');
module.exports=function loader({env={},mocks={},fetch,clock={now:Date.now()},opaque=false}={}) {
  const cache=new Map();
  class ClockDate extends Date {constructor(...args){super(...(args.length?args:[clock.now]));} static now(){return clock.now;}}
  function load(relative) {
    const file=path.isAbsolute(relative)?relative:path.join(root,relative);
    if(mocks[file])return mocks[file];if(cache.has(file))return cache.get(file);
    if(file.endsWith('.json'))return JSON.parse(fs.readFileSync(file,'utf8'));
    const module={exports:{}};cache.set(file,module.exports);
    const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText;
    new Function('require','module','exports','process','fetch','Date','performance',compiled)(name=>{
      if(name==='server-only')return {};if(mocks[name])return mocks[name];
      if(name.startsWith('@/')||name.startsWith('.')) {
        const target=name.startsWith('@/')?path.join(root,name.slice(2)):path.resolve(path.dirname(file),name);
        if(opaque&&!name.endsWith('/admin')&&!name.includes('playContestApi')) {
          if(mocks[target+'.ts'])return mocks[target+'.ts'];
          return new Proxy({PlayEngineError:class extends Error {}},{get:(object,key)=>key in object?object[key]:()=>{throw Error('Unexpected protected side effect: '+name);}});
        }
        return load(fs.existsSync(target)?target:target+'.ts');
      }
      return require(name);
    },module,module.exports,{env},fetch||(()=>{throw Error('Network forbidden in local security tests');}),ClockDate,{now:()=>clock.now});
    cache.set(file,module.exports);return module.exports;
  } return load;
};
