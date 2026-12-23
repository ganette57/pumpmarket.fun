'use strict';
const a=require('node:assert/strict'),fs=require('fs'),path=require('path'),{execFileSync}=require('child_process');
const root=path.resolve(__dirname,'../..'),base='bd9c0e05d5e8263d379d7ebdac75531d8fe0f7ce';
const candidates=execFileSync('git',['ls-tree','-r','--name-only',base,'app/src','programs'],{cwd:root,encoding:'utf8'}).trim().split('\n');
const frozen=candidates.filter(p=>p.startsWith('programs/')||/^app\/src\/app\/(trade|live|create|contest)\//.test(p)||p==='app/src/components/FeedTradeSheet.tsx'||p==='app/src/lib/markets.ts'||p==='app/src/lib/contest.ts'||p==='app/src/app/api/markets/contest/route.ts'||p==='app/src/app/api/markets/propose/route.ts'||p==='app/src/lib/playEngine.ts'||/^app\/src\/lib\/(flashCrypto|liveMicro)\//.test(p));
for(const p of frozen)a.deepEqual(fs.readFileSync(path.join(root,p)),execFileSync('git',['show',base+':'+p],{cwd:root}),p);
a.equal(fs.existsSync(path.join(root,'app/supabase/production/10_contest_verified_bridge.sql')),false);
a.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'app/vercel.json'))).crons,JSON.parse(execFileSync('git',['show',base+':vercel.json'],{cwd:root,encoding:'utf8'})).crons);
console.log('PASS '+frozen.length+' trading/Create/Live/Feed/contest/PLAY/program/Flash sources byte-identical to base and resolution crons unchanged');
