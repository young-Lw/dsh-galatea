import fs from 'node:fs';
import crypto from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {conversationPath} from './conversation-paths.mjs';

const GROUP=/^group:[1-9]\d{4,14}$/,HASH=/^[a-f0-9]{24}$/;
const sourceCodes = new Set(['missing-evidence', 'invalid-evidence', 'missing-receipt', 'wrong-receipt', 'batch-mismatch', 'journal-mismatch']);
function sourceDetailView(value) {
 if (!sourceCodes.has(value?.code) || !Number.isInteger(value.expected) || value.expected < 0 || value.expected > 32) return null;
 const counts = {};
 for (const name of ['omitted', 'unknown', 'duplicate']) {
  if (Number.isSafeInteger(value[name]) && value[name] >= 0) counts[name] = Math.min(32, value[name]);
 }
 return { code: value.code, expected: value.expected, ...counts };
}
const revision=()=>crypto.randomUUID();
const guardPath=(root,key)=>{if(!GROUP.test(key))throw Error('INVALID_LURKING_SCOPE');return conversationPath(root,key,'lurking-guard.json');};
const commandPath=(admin,key)=>safePath(admin,'lurking-retries',key.replace(':','-')+'.json');
function read(file){if(!fs.existsSync(file))return null;return JSON.parse(fs.readFileSync(file,'utf8'));}
function state(root,key){
 const value=read(guardPath(root,key));if(!value)return null;
 if(value.version!==1||!HASH.test(value.fingerprint)||typeof value.revision!=='string'||
    !Number.isSafeInteger(value.failures)||value.failures<0||value.failures>2||
    !Number.isSafeInteger(value.after)||!Number.isSafeInteger(value.through)||value.through<value.after||
    !['watching','paused','resolved'].includes(value.status))throw Error('INVALID_LURKING_GUARD');
 return value;
}
export function lurkingPageFingerprint(key,page,after=0){
 return crypto.createHash('sha256').update(JSON.stringify([key,after,page.through,page.records.map(r=>[r.id,r.seq,r.journalRef?.sha256??null])])).digest('hex').slice(0,24);
}
function pending(admin,key,s,now){
 if(!admin||!s||s.status!=='paused')return null;
 const c=read(commandPath(admin,key));
 return c?.version===1&&c.revision===s.revision&&c.fingerprint===s.fingerprint&&
   typeof c.id==='string'&&c.id!==s.lastRetryId&&Number.isFinite(c.at)&&c.at<=now&&now-c.at<86400000?c:null;
}
export function lurkingGuardView(root,admin,key,now=Date.now()){
 try{const s=state(root,key);if(!s)return null;const sourceDetail=sourceDetailView(s.sourceDetail);return{status:s.status,revision:s.revision,failures:s.failures,
  after:s.after,through:s.through,lastFailureAt:s.lastFailureAt,lastRetryAt:s.lastRetryAt,resolvedAt:s.resolvedAt,
  ...(sourceDetail?{sourceDetail}:{}),retryPending:Boolean(pending(admin,key,s,now))};}catch{return{status:'unavailable',retryPending:false};}
}
export function queueLurkingRetry(root,admin,{scope,revision:expected},now=Date.now()){
 const s=state(root,scope);
 if(!s||s.status!=='paused'||s.revision!==expected)return{status:'stale'};
 if(pending(admin,scope,s,now))return{status:'pending'};
 fs.mkdirSync(safePath(admin,'lurking-retries'),{recursive:true});
 atomicJson(commandPath(admin,scope),{version:1,id:revision(),revision:s.revision,fingerprint:s.fingerprint,at:now});
 return{status:'queued'};
}
// This is a retry guard, not a memory cursor. Neither rejection nor retry grants
// source validity or advances the history window. Only the normal apply can do so.
export class LurkingGuard{
 constructor(root,admin,{now=Date.now}={}){this.root=root;this.admin=admin;this.now=now;this.unavailable=new Set();}
 permit(key,page,after){
  if(this.unavailable.has(key))return false;
  try{
   const s=state(this.root,key),fingerprint=lurkingPageFingerprint(key,page,after);
   if(!s||s.fingerprint!==fingerprint||s.status!=='paused')return true;
   const c=pending(this.admin,key,s,this.now());if(!c)return false;
   // Consume before returning a task. A cancelled/failed request cannot spend the
   // same manual grant again, including after a process restart.
   atomicJson(guardPath(this.root,key),{...s,revision:revision(),lastRetryId:c.id,lastRetryAt:this.now()});
   return true;
  }catch{this.unavailable.add(key);return false;}
 }
 rejected(key,page,after,detail){
  try{
   const old=state(this.root,key),fingerprint=lurkingPageFingerprint(key,page,after),same=old?.fingerprint===fingerprint;
   const failures=Math.min(2,(same?old.failures:0)+1);
   atomicJson(guardPath(this.root,key),{...(same?old:{}),version:1,revision:revision(),fingerprint,
    after,through:page.through,failures,status:failures>=2?'paused':'watching',lastFailureAt:this.now(),reason:'source-rejected',sourceDetail:sourceDetailView(detail)});
  }catch{this.unavailable.add(key);}
 }
 accepted(key,page,after){
  try{const s=state(this.root,key);if(!s||s.fingerprint!==lurkingPageFingerprint(key,page,after))return;
   atomicJson(guardPath(this.root,key),{...s,revision:revision(),failures:0,status:'resolved',resolvedAt:this.now()});
  }catch{this.unavailable.add(key);}
 }
}
