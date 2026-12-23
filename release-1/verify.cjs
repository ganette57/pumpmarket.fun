'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=path.resolve(__dirname,'..');let n=0;
for(const line of fs.readFileSync(path.join(root,'SHA256SUMS'),'utf8').trim().split('\n')){
 const m=line.match(/^([a-f0-9]{64})  (.+)$/);
 if(!m||path.isAbsolute(m[2])||m[2].split('/').includes('..'))throw Error('Invalid manifest entry');
 if(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,m[2]))).digest('hex')!==m[1])throw Error('Fingerprint differs: '+m[2]);n++;
}
console.log('PASS '+n+' Release 1 fingerprints; no connection attempted');
