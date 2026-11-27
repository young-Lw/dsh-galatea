import fs from'node:fs';import{safePath,atomicJson}from'./store.mjs';
import{conversationRoot}from'./conversation-paths.mjs';
export const SCOPE=/^(?:private|group):[1-9]\d{4,14}$/;
export function knownScopes(root,ownerQQ){const dir=conversationRoot(root),keys=fs.existsSync(dir)?fs.readdirSync(dir).flatMap(n=>/^(group|private)-[1-9]\d{4,14}$/.test(n)?[n.replace('-',':')]:[]):[];if(ownerQQ)keys.push('private:'+ownerQQ);return[...new Set(keys)].sort();}
export function loadTargetSettings(admin){const f=safePath(admin,'social-targets.json');return fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{version:1,targets:{}};}
export function targetPolicy(settings,key,ownerQQ){return{proactive:true,mean:key.startsWith('group:')?2.5:key==='private:'+ownerQQ?1.5:1,unit:key.startsWith('group:')||key==='private:'+ownerQQ?'day':'week',aliases:[],...settings.targets[key]};}
export function validateTarget(input,known){
 if(!input||Object.keys(input).some(k=>!['scope','proactive','mean','unit','lurkingMinutes','aliases'].includes(k))||!SCOPE.test(input.scope)||!known.includes(input.scope))throw new Error('目标必须是已有QQ会话');
 if(typeof input.proactive!=='boolean'||typeof input.mean!=='number'||!Number.isFinite(input.mean)||input.mean<0||input.mean>6||!['day','week'].includes(input.unit))throw new Error('主动期望数须为0–6，单位为日或周');
 if(input.lurkingMinutes!==undefined&&(!Number.isInteger(input.lurkingMinutes)||input.lurkingMinutes<15||input.lurkingMinutes>1440))throw new Error('潜水周期须为15–1440分钟');
 if(!Array.isArray(input.aliases)||input.aliases.length>8||input.aliases.some(a=>typeof a!=='string'||!a.trim()||a.length>24||/[<>\r\n]/.test(a)))throw new Error('转达称呼最多8个，每个不超过24字');
 return{scope:input.scope,proactive:input.proactive,mean:input.mean,unit:input.unit,...(input.lurkingMinutes?{lurkingMinutes:input.lurkingMinutes}:{}),aliases:[...new Set(input.aliases.map(a=>a.trim()))]};
}
export function saveTargetSettings(admin,root,ownerQQ,input){const entry=validateTarget(input,knownScopes(root,ownerQQ)),state=loadTargetSettings(admin);state.targets[entry.scope]=Object.fromEntries(Object.entries(entry).filter(([k])=>k!=='scope'));atomicJson(safePath(admin,'social-targets.json'),state);return entry;}
export function allowedScope(config,key){const[kind,id]=key.split(':');if(!SCOPE.test(key))return false;if(kind==='group')return config.groupPolicy==='open'||config.groupPolicy==='allowlist'&&(config.groupAllowFrom??[]).map(String).includes(id);return config.dmPolicy==='open'?!(config.allowFrom?.length)||config.allowFrom.map(String).includes(id):config.dmPolicy==='admin'&&(config.adminUsers??[]).map(String).includes(id);}
