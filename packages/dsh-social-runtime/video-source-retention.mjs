// Private source metadata, not media or a new observation. Integrity hashes
// detect accidental drift; they are not authentication against a local editor.
import crypto from'node:crypto';
import{clean,digest}from'./expansion-common.mjs';
import{videoIdentity,verifiedVideoEvidence}from'./video-continuation.mjs';
import{readingCurrent}from'./read-intent.mjs';
import{validPageRelation}from'./video-parts.mjs';

export const VIDEO_SOURCE_BYTES=20*1024;
const same=(a,b)=>a!==undefined&&b!==undefined&&digest(a)===digest(b);
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const fields=(v,keys)=>plain(v)&&Object.keys(v).every(k=>keys.includes(k));
const short=(v,n=100)=>typeof v==='string'&&v.length>0&&v.length<=n&&!/[\x00-\x1f]|https?:\/\/|[A-Za-z]:[\\/]|\bBearer\s|\bsk-[\w-]{8,}/i.test(v);
const time=v=>Number.isFinite(v)&&v>=0;
const copy=v=>JSON.parse(JSON.stringify(v));
const encoded=v=>JSON.stringify(v);
const bytes=v=>Buffer.byteLength(encoded(v));
const hash=v=>crypto.createHash('sha256').update(encoded(v)).digest('hex');
const scoped=v=>short(v,80);
const range=(r,d)=>fields(r,['start','end'])&&time(r.start)&&Number.isFinite(r.end)&&r.end>r.start&&r.end<=d;
const events=d=>Object.values(d?.data?.days??{}).flatMap(day=>Array.isArray(day?.events)?day.events:[]);
const unavailable=reason=>({mode:'unavailable',reason});
const context=d=>{try{return d.videoLifecycleSource?.();}catch{return null;}};
const forbidden=new Set(['__proto__','constructor','prototype','path','file','url','token','authorization','cookie','transcript','segments','readIntent','question','sourceQQ','sourceMessageId','sourceId']);
function metadataJSON(value,depth=0){
 if(depth>8)return false;if(value==null||typeof value==='boolean')return true;
 if(typeof value==='number')return Number.isFinite(value);
 if(typeof value==='string')return value.length<=2000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]|https?:\/\/|[A-Za-z]:[\\/]|\bBearer\s|\bsk-[\w-]{8,}/i.test(value);
 if(Array.isArray(value))return value.length<=80&&value.every(v=>metadataJSON(v,depth+1));
 return plain(value)&&Object.keys(value).length<=32&&Object.entries(value).every(([k,v])=>!forbidden.has(k)&&v!==undefined&&metadataJSON(v,depth+1));
}
function binding(value,scope){
 if(value==null)return undefined;
 if(!plain(value)||value.scope!==scope||!Array.isArray(value.qqs)||value.qqs.length>16||!value.qqs.every(q=>short(q,80))||value.correctionRevision==='unavailable')return null;
 const revision=value.correctionRevision;if(!(typeof revision==='string'&&short(revision,80)||Number.isSafeInteger(revision)&&revision>=0))return null;
 return{scope,qqs:[...value.qqs],correctionRevision:revision};
}
function currentBinding(v,scope,b){
 if(b==null)return true;if(binding(b,scope)===null)return false;
 try{return readingCurrent(v.rt,scope,null,b,{persisted:true})===true;}catch{return false;}
}
function usableJob(v,j,now){
 if(!j||j.evidenceStale||j.readBinding&&!currentBinding(v,j.scope,j.readBinding))return null;
 try{return verifiedVideoEvidence(j,now);}catch{return null;}
}
export {usableJob as currentVideoJobEvidence};
function minimalJob(j){
 const id=videoIdentity(j.metadata),b=binding(j.readBinding,j.scope);
 if(!id||b===null||!short(j.id)||!short(j.eventId)||j.scope!==undefined&&!scoped(j.scope)||!Array.isArray(j.frameTimes)||j.frameTimes.length>40||!j.frameTimes.every(Number.isFinite)||typeof j.result?.summary!=='string'||!j.result.summary.trim()||j.result.summary.length>700||!fields(j.coverage,['range','frameTimes','initialFrameCount','sheetCount','transcriptSource','audio','transcriptSelection','adequacy','continuousVision','audioEmotion']))return null;
 const relation=j.metadata.pageRelation;
 if(relation!==undefined&&!validPageRelation(relation,id,j.finishedAt))return null;
 const out={id:j.id,eventId:j.eventId,autonomous:j.autonomous,status:j.status,at:j.at,finishedAt:j.finishedAt,...(j.scope===undefined?{}:{scope:j.scope}),...(b?{readBinding:b}:{}),metadata:{...id,...(relation?{pageRelation:copy(relation)}:{})},result:{summary:j.result.summary},range:copy(j.range),frameTimes:[...j.frameTimes],coverage:copy(j.coverage)};
 return metadataJSON(out)?out:null;
}
function eventBasis(e){return{id:e.id,activity:e.activity,status:e.status,start:e.start,end:e.end,projectId:e.projectId,videoProjectId:e.videoProjectId,continuation:e.continuation?.id,videoResume:e.videoResume?.project,video:e.video};}
function minimalEvent(e){
 if(!e||!short(e.id)||!short(e.activity,32)||!['active','completed','interrupted'].includes(e.status)||!time(e.start)||!time(e.end)||e.end<=e.start||e.video&&!fields(e.video,['job','title','bvid','status','range','adequacy']))return null;
 const out={id:e.id,activity:e.activity,status:e.status,start:e.start,end:e.end,...(e.projectId?{projectId:e.projectId}:{}),...(e.videoProjectId?{videoProjectId:e.videoProjectId}:{}),...(e.continuation?.id?{continuation:{id:e.continuation.id}}:{}),...(e.videoResume?.project?{videoResume:{project:e.videoResume.project}}:{}),...(e.video?{video:copy(e.video)}:{})};
 return metadataJSON(out)?out:null;
}
function validReceipt(r,id,now){return fields(r,['job','at','start','end','hash'])&&short(r.job)&&time(r.at)&&r.at<=now&&range({start:r.start,end:r.end},id.duration)&&/^[a-f0-9]{24}$/.test(r.hash);}
function validTrack(track,now){
 const id=videoIdentity(track?.identity);
 return !!id&&track?.version===1&&track.key===digest(id)&&Number.isSafeInteger(track.revision)&&track.revision>0&&Array.isArray(track.receipts)&&track.receipts.length>0&&track.receipts.length<=32&&new Set(track.receipts.map(r=>r.job)).size===track.receipts.length&&track.receipts.every(r=>validReceipt(r,id,now));
}
function packed(data){const out={...data};delete out.seal;return{...out,seal:hash(out)};}
function unchanged(a,b){if(!a||!b)return false;const x={...a},y={...b};for(const k of['updatedAt','seal']){delete x[k];delete y[k];}return same(x,y);}
function capsule(value,now){
 try{
  if(!fields(value,['version','project','identity','lastResultHash','job','event','receipts','trackKey','retiredJobs','retiredEvent','createdAt','updatedAt','revoked','seal'])||value.version!==1||!short(value.project,96)||!time(now)||!time(value.createdAt)||!time(value.updatedAt)||value.createdAt>value.updatedAt||value.updatedAt>now||bytes(value)>VIDEO_SOURCE_BYTES)return null;
  const data={...value};delete data.seal;if(typeof value.seal!=='string'||value.seal!==hash(data)||!/^[a-f0-9]{24}$/.test(value.lastResultHash)||!same(videoIdentity(value.identity),value.identity)||value.trackKey!==digest(value.identity))return null;
  const j=minimalJob(value.job),e=minimalEvent(value.event),proof=verifiedVideoEvidence(j,now);
  if(!j||!e||!proof||!same(j,value.job)||!same(e,value.event)||!same(proof.identity,value.identity)||e.id!==j.eventId||e.start>now||e.status==='completed'&&e.end>now||!Array.isArray(value.receipts)||!value.receipts.length||value.receipts.length>32||new Set(value.receipts.map(x=>x.receipt?.job)).size!==value.receipts.length)return null;
  if(!value.receipts.every(x=>fields(x,['receipt','scope','readBinding'])&&validReceipt(x.receipt,value.identity,now)&&(x.scope===undefined||scoped(x.scope))&&binding(x.readBinding,x.scope)!==null))return null;
  if(!value.receipts.some(x=>same(x.receipt,proof.receipt))||!Array.isArray(value.retiredJobs)||value.retiredJobs.length>32||new Set(value.retiredJobs).size!==value.retiredJobs.length||!value.retiredJobs.every(id=>value.receipts.some(x=>x.receipt.job===id))||typeof value.retiredEvent!=='boolean')return null;
  if(value.revoked!==undefined&&(!fields(value.revoked,['at','reason'])||value.revoked.reason!=='revoked'||!time(value.revoked.at)||value.revoked.at>value.updatedAt))return null;
  return value;
 }catch{return null;}
}
function matchesProject(c,p){return c.project===p?.id&&same(c.identity,videoIdentity(p.videoIdentity))&&c.lastResultHash===digest(p.lastResult);}
function sourceRow(v,receipt,c,now){
 if(c?.revoked&&c.receipts.some(x=>same(x.receipt,receipt)))return null;
 const live=(v.data.jobs??[]).find(j=>j?.id===receipt.job);
 if(live){const proof=usableJob(v,live,now),b=binding(live.readBinding,live.scope);return proof&&b!==null&&same(proof.receipt,receipt)?{receipt:copy(receipt),...(live.scope===undefined?{}:{scope:live.scope}),...(b?{readBinding:b}:{})}:null;}
 const held=c&&!c.revoked&&c.retiredJobs.includes(receipt.job)&&c.receipts.find(x=>same(x.receipt,receipt));
 return held&&currentBinding(v,held.scope,held.readBinding)?copy(held):null;
}
export function validateRetainedTrack(v,track,value,now=Date.now()){
 try{if(!v?.data||!Array.isArray(v.data.jobs)||!validTrack(track,now))return false;
  const c=value==null?null:capsule(value,now);if(value!=null&&!c)return false;
  if(c&&!same(c.identity,videoIdentity(track.identity)))return false;
  return track.receipts.every(r=>!!sourceRow(v,r,c,now));
 }catch{return false;}
}
export function retainedVideoInputs(d,p){
 try{
  const v=context(d),now=d.now();if(!v?.data||!Array.isArray(v.data.jobs)||!p?.lastResult||!time(now))return unavailable('source-unavailable');
  const value=p.videoSource,c=value===undefined?null:capsule(value,now);
  if(value!==undefined&&!c)return unavailable('capsule-invalid');
  const live=v.data.jobs.find(j=>j?.id===p.lastResult.job),e=events(d).find(e=>e?.id===p.lastResult.event);
  const eligible=c&&matchesProject(c,p)&&!c.revoked;
  const j=live??(eligible&&c.retiredJobs.includes(p.lastResult.job)?c.job:null);
  if(!j)return unavailable('job-missing');
  const proof=usableJob(v,j,now);
  if(c?.revoked&&(!live||!proof||proof.receipt.at<=c.revoked.at||same(proof.receipt,verifiedVideoEvidence(c.job,now)?.receipt)))return unavailable('revoked');
  if(!proof||!same(proof.identity,videoIdentity(p.videoIdentity))||j.id!==p.lastResult.job||j.eventId!==p.lastResult.event||j.finishedAt!==p.lastResult.at||clean(j.result.summary,150)!==p.lastResult.text||!same(j.range,p.lastResult.range)||j.coverage.adequacy!==p.lastResult.adequacy)return unavailable(live?'live-job-invalid':'retained-job-invalid');
  const event=e??(eligible&&c.retiredEvent?c.event:null);
  if(!event)return unavailable('event-missing');
  if(!minimalEvent(event)||event.id!==j.eventId||event.start>now||event.status==='completed'&&event.end>now||event.activity!==p.activity||event.videoProjectId!==p.id||event.video?.status!=='processed'||event.video.job!==j.id||event.video.bvid!==proof.identity.bvid||!same(event.video.range,j.range)||event.video.adequacy!==j.coverage.adequacy)return unavailable(e?'live-event-invalid':'retained-event-invalid');
  const mode=live&&e?'live':'retained',sourceToken=digest({mode,job:proof.receipt,event:eventBasis(event),seal:c?.seal??null});
  return{job:j,event,sourceToken,mode};
 }catch{return unavailable('source-invalid');}
}
export function sealVideoSource(d,p,s,{retireJob=false,retireEvent=false}={}){
 try{
  const v=context(d),now=d.now();if(!v?.data||!Array.isArray(v.data.jobs)||!time(now)||!s?.token)return null;
  const state={...s};delete state.token;if(digest(state)!==s.token||s.project!==p.id||!same(s.lastResult,p.lastResult)||!same(s.identity,videoIdentity(p.videoIdentity)))return null;
  const previous=p.videoSource===undefined?null:capsule(p.videoSource,now);if(p.videoSource!==undefined&&!previous)return null;
  const live=v.data.jobs.find(j=>j?.id===s.job),old=previous&&!previous.revoked&&previous.retiredJobs.includes(s.job)?previous.job:null,j=live??old;
  const proof=usableJob(v,j,now),e=events(d).find(e=>e?.id===s.event?.id)??(previous&&!previous.revoked&&previous.retiredEvent?previous.event:null);
  if(!proof||!same(proof.receipt,s.receipt)||!same(proof.identity,s.identity)||j.id!==p.lastResult.job||!same(eventBasis(e??{}),s.event)||previous?.revoked&&(proof.receipt.at<=previous.revoked.at||same(proof.receipt,verifiedVideoEvidence(previous.job,now)?.receipt)))return null;
  const track=v.data.resumeTracks?.find(t=>t?.key===proof.key);if(!validateRetainedTrack(v,track,previous,now)||track.key!==s.trackKey||digest(track)!==s.trackBasis)return null;
  const job=minimalJob(j),event=minimalEvent(e);if(!job||!event)return null;
  const receipts=track.receipts.map(r=>sourceRow(v,r,previous,now));if(receipts.some(r=>!r))return null;
  const retiredJobs=previous&&!previous.revoked?previous.retiredJobs.filter(id=>receipts.some(r=>r.receipt.job===id&&previous.receipts.some(old=>same(old.receipt,r.receipt)))):[];
  const out=packed({version:1,project:p.id,identity:copy(proof.identity),lastResultHash:digest(p.lastResult),job,event,receipts,trackKey:track.key,retiredJobs,retiredEvent:!!previous&&!previous.revoked&&previous.retiredEvent&&same(eventBasis(previous.event),eventBasis(event)),createdAt:previous&&!previous.revoked?previous.createdAt:now,updatedAt:now});
  if(retireJob&&!out.retiredJobs.includes(job.id))out.retiredJobs.push(job.id);if(retireEvent)out.retiredEvent=true;
  const sealed=unchanged(out,previous)?copy(previous):packed(out);return capsule(sealed,now)?sealed:null;
 }catch{return null;}
}
export function markRetiredVideoSource(value,{jobs=[],eventId}={},now=Date.now()){
 try{const c=capsule(value,now);if(!c||c.revoked||!Array.isArray(jobs)||jobs.length>32||!jobs.every(id=>c.receipts.some(x=>x.receipt.job===id))||eventId!==undefined&&eventId!==c.event.id)return null;
  const out=packed({...copy(c),retiredJobs:[...new Set([...c.retiredJobs,...jobs])],retiredEvent:c.retiredEvent||eventId!==undefined,updatedAt:now});return unchanged(out,c)?copy(c):capsule(out,now)?out:null;
 }catch{return null;}
}
export function revokeRetainedVideoSource(value,now=Date.now()){
 try{const c=capsule(value,now);if(!c)return null;if(c.revoked)return copy(c);const out=packed({...copy(c),updatedAt:now,revoked:{at:now,reason:'revoked'}});return capsule(out,now)?out:null;}catch{return null;}
}
