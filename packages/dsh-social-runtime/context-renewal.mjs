// Local administrator channel. The console creates requests; only the running
// social host commits conversation boundaries. No model or QQ transport here.
import fs from 'node:fs';
import crypto from 'node:crypto';
import {atomicJson, safePath} from './store.mjs';
import {knownScopes, SCOPE} from './expansion-settings.mjs';
import {styleBaseline} from './self-memory.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const styleValues = {
  warmth:['gentle','warm','bright'], playfulness:['quiet','light','natural'],
  emoticons:['none','occasional'], questions:['needed','sometimes'],
  tilde:['avoid','occasional'], length:['short','natural']
};
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function readIfPresent(file) {
  try { return read(file); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}
const dir = (admin, part) => safePath(admin, 'context-renewal', part);
const stateFile = admin => safePath(admin, 'context-renewal', 'current.json');
function loadBoundaries(admin) {
  const file = stateFile(admin);
  if (!fs.existsSync(file)) return {version:1, scopes:{}};
  const state = read(file);
  if (state?.version !== 1 || !state.scopes || typeof state.scopes !== 'object' || Array.isArray(state.scopes)) throw Error('会话切换记录格式错误');
  for (const [scope, b] of Object.entries(state.scopes)) {
    if (!SCOPE.test(scope) || typeof b?.generation !== 'string' || !UUID.test(b.generation) ||
        typeof b.request !== 'string' || !UUID.test(b.request) ||
        !Number.isSafeInteger(b.seq) || b.seq < 0 || !Number.isSafeInteger(b.at) ||
        !b.pausedStyle || typeof b.pausedStyle !== 'object' || Array.isArray(b.pausedStyle) ||
        Object.entries(b.pausedStyle).some(([field,revision]) => !Object.hasOwn(styleValues,field) ||
          !Number.isSafeInteger(revision) || revision < 0)) throw Error('会话切换记录格式错误');
  }
  return state;
}
function queueFile(admin, area, id) {
  if (!UUID.test(id)) throw Error('请求编号格式无效');
  return safePath(dir(admin, area), id+'.json');
}
function loadRequests(admin, area, limit=Infinity) {
  const folder = dir(admin, area);
  if (!fs.existsSync(folder)) return [];
  const names = fs.readdirSync(folder).filter(name => name.endsWith('.json') && UUID.test(name.slice(0,-5)));
  // Terminal files are retained for idempotent retries; read only the recent
  // ones for the control-center view. The runtime only scans pending files.
  const recent = Number.isFinite(limit) ? names.sort((a,b) =>
    fs.statSync(safePath(folder,b)).mtimeMs - fs.statSync(safePath(folder,a)).mtimeMs).slice(0,limit) : names;
  // The other process can move a pending file to history between list and read.
  return recent.map(name => readIfPresent(safePath(folder,name))).filter(request => request !== undefined);
}
function styleState(root) {
  const file = safePath(root, 'self-memory.json');
  return fs.existsSync(file) ? read(file).style ?? {} : {};
}
function preferences(style) {
  return Object.fromEntries(Object.entries(styleValues)
    .filter(([key, values]) => values.includes(style.values?.[key]))
    .map(([key]) => [key,style.values[key]]));
}
function publicRequest(request) {
  return {id:request.id, scope:request.scope, createdAt:request.createdAt,
    pauseFields:request.pauseFields,
    targets:request.targets.map(({scope,status,reason,appliedAt}) =>
      ({scope,status,...(reason?{reason}:{}),...(appliedAt?{appliedAt}:{})}))};
}
export function readContextRenewal(root, admin) {
  const records = [...loadRequests(admin,'pending'), ...loadRequests(admin,'history',20)];
  const requests = [...new Map(records.map(r => [r.id,r])).values()];
  return {scopes:knownScopes(root), preferences:preferences(styleState(root)),
    requests:requests.sort((a,b)=>b.createdAt-a.createdAt).map(publicRequest)};
}
export function requestContextRenewal(root, admin, input) {
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(k=>!['id','scope','pauseFields'].includes(k)) ||
      typeof input.id!=='string' || !UUID.test(input.id) || typeof input.scope!=='string' || !(input.scope==='all' || SCOPE.test(input.scope)) ||
      !Array.isArray(input.pauseFields) || input.pauseFields.length>6 ||
      new Set(input.pauseFields).size!==input.pauseFields.length ||
      input.pauseFields.some(k=>typeof k!=='string'||!Object.hasOwn(styleValues,k))) throw Error('切换请求格式无效');
  const fields = [...input.pauseFields].sort();
  for (const area of ['pending','history']) {
    const file = queueFile(admin,area,input.id);
    const old=readIfPresent(file);
    if (old !== undefined) {
      if (old.scope!==input.scope || JSON.stringify(old.pauseFields)!==JSON.stringify(fields)) throw Error('同一请求编号的设置不一致');
      return publicRequest(old);
    }
  }
  const known=knownScopes(root);
  if (!known.length || (input.scope!=='all' && !known.includes(input.scope))) throw Error('请选择已有 QQ 会话');
  const scopes=input.scope==='all'?known:[input.scope];
  const busy=loadRequests(admin,'pending').some(r=>r.targets.some(t=>t.status==='pending'&&scopes.includes(t.scope)));
  if (busy) throw Error('已有会话切换正在等待，请查看进度');
  const style=styleState(root), current=preferences(style);
  if (fields.some(k=>!Object.hasOwn(current,k))) throw Error('表达偏好已变化，请刷新设置');
  const request={id:input.id, scope:input.scope, createdAt:Date.now(), pauseFields:fields,
    pausedStyle:styleBaseline(style,fields), targets:scopes.map(scope=>({scope,status:'pending'}))};
  fs.mkdirSync(dir(admin,'pending'),{recursive:true});
  atomicJson(queueFile(admin,'pending',input.id),request);
  return publicRequest(request);
}

export class ContextRenewals {
  constructor(root,admin) {
    this.root=root; this.admin=admin; this.state=loadBoundaries(admin); this.running=false;
  }
  boundary(scope) { return Object.hasOwn(this.state.scopes,scope) ? this.state.scopes[scope] : null; }
  async process({isIdle, sequence, rotate, onApplied=()=>{}}) {
    if (this.running) return;
    this.running=true;
    try {
      const requests=loadRequests(this.admin,'pending').sort((a,b)=>a.createdAt-b.createdAt);
      for (const request of requests) {
        const file=queueFile(this.admin,'pending',request.id);
        for (const target of request.targets) {
          if (target.status!=='pending') continue;
          const key=target.scope;
          if (!SCOPE.test(key)) throw Error('无效 QQ 会话');
          const acknowledge=()=>{
            const applied=this.boundary(key);
            target.status='applied'; target.appliedAt=applied.at;
          };
          if (this.boundary(key)?.request===request.id) {
            // A crash after the boundary commit but before the progress write.
            acknowledge();
          } else {
            if (!isIdle(key)) continue;
            const generation=crypto.randomUUID();
            const commit=()=>{
              if (!isIdle(key)) throw Error('CONTEXT_RENEWAL_BUSY');
              const seq=sequence(key);
              if (!Number.isSafeInteger(seq)||seq<0) throw Error('CONTEXT_SEQUENCE_UNAVAILABLE');
              const boundary={generation,seq,at:Date.now(),request:request.id,pausedStyle:{...request.pausedStyle}};
              const next={version:1,scopes:{...this.state.scopes,[key]:boundary}};
              atomicJson(stateFile(this.admin),next);
              this.state=next;
            };
            try {
              const done=await rotate(key,generation,commit,()=>isIdle(key));
              if (this.boundary(key)?.generation===generation) {
                onApplied(key); acknowledge();
              } else if (!done) continue;
              else throw Error('CONTEXT_GENERATION_UNCONFIRMED');
            } catch (error) {
              if (this.boundary(key)?.generation===generation) acknowledge();
              else if (error.message==='CONTEXT_RENEWAL_BUSY') continue;
              else {target.status='failed';target.reason='SWITCH_FAILED';}
            }
          }
          // If this fails, do not apply a later request before its receipt is durable.
          atomicJson(file,request);
        }
        if (request.targets.every(t=>t.status!=='pending')) {
          fs.mkdirSync(dir(this.admin,'history'),{recursive:true});
          fs.renameSync(file,queueFile(this.admin,'history',request.id));
        }
      }
    } finally { this.running=false; }
  }
}
