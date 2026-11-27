// A private lifecycle snapshot binds a choice to an already saved video job.
// It never turns sampled coverage into work completion or authorizes new input.
import{clean,digest}from'./expansion-common.mjs';
import{videoIdentity,verifiedVideoEvidence,videoTracks,processingCoverage,resumeOn,crossPartCandidate}from'./video-continuation.mjs';
import{readingCurrent}from'./read-intent.mjs';
import{validPageRelation}from'./video-parts.mjs';
import{continuityOn}from'./continuity-controls.mjs';
import{retainedVideoInputs,validateRetainedTrack,sealVideoSource,markRetiredVideoSource,revokeRetainedVideoSource}from'./video-source-retention.mjs';
const VIDEO=new Set(['看视频','看动画','看纪录片','看电影','看剧']);
const phase=p=>p.phase==null?'active':['active','paused','ended'].includes(p.phase)?p.phase:'paused';
const same=(a,b)=>a!==undefined&&b!==undefined&&digest(a)===digest(b);
const eventList=d=>Object.values(d.data.days??{}).flatMap(day=>day.events??[]);
const linked=(e,id)=>e.projectId===id||e.continuation?.id===id||e.videoProjectId===id||e.videoResume?.project===id;
const invalid=()=>{throw Error('INVALID_VIDEO_PROJECT_SOURCE');};
const eventBasis=e=>({id:e.id,activity:e.activity,status:e.status,start:e.start,end:e.end,projectId:e.projectId,videoProjectId:e.videoProjectId,continuation:e.continuation?.id,videoResume:e.videoResume?.project,video:e.video});
function stateFor(d,p,mode){
 const v=d.videoLifecycleSource?.(),now=d.now();if(!v?.data||!Array.isArray(v.data.jobs)||!VIDEO.has(p?.activity)||p.lastResult?.kind!=='video-evidence'||!['active','paused','ended'].includes(p.phase??'active'))return null;
 const input=retainedVideoInputs(d,p),j=input?.job;if(!j||input.reason||j?.frameTimes!=null&&!Array.isArray(j.frameTimes))return null;
 const proof=verifiedVideoEvidence(j,now),id=videoIdentity(p.videoIdentity);
 if(!j||!proof||!id||j.evidenceStale||!same(id,proof.identity)||j.eventId!==p.lastResult.event||j.metadata.bvid!==p.lastResult.bvid||p.lastResult.at!==j.finishedAt||p.lastResult.text!==clean(j.result.summary,150)||!same(p.lastResult.range,j.range)||p.lastResult.adequacy!==j.coverage.adequacy)return null;
 if(j.readBinding){try{if(!readingCurrent(v.rt,j.scope,null,j.readBinding,{persisted:true}))return null;}catch{return null;}}
 if(!Array.isArray(p.videoJobs)||p.videoJobs.length>40||!p.videoJobs.includes(j.id)||!Array.isArray(p.videoReceipts)||p.videoReceipts.length>64||!p.videoReceipts.includes(digest([j.id,j.range,j.frameTimes,j.coverage.adequacy])))return null;
 const e=input.event;
 // A later offline interruption is not completion, but does not erase material
 // successfully processed before it. Only a future resume may use that proof.
 const allowed=mode==='details'?['active','completed','interrupted']:['active','completed'];
 if(!e||e.activity!==p.activity||e.videoProjectId!==p.id||!allowed.includes(e.status)||!Number.isFinite(e.start)||!Number.isFinite(e.end)||e.start>now||e.end<=e.start||e.status==='active'&&e.end<=now||e.status==='completed'&&e.end>now||e.video?.status!=='processed'||e.video.job!==j.id||e.video.bvid!==id.bvid||!same(e.video.range,j.range)||e.video.adequacy!==j.coverage.adequacy)return null;
 // Require a persisted receipt. Reading may not silently rebuild or heal one.
 const stored=Array.isArray(v.data.resumeTracks)?v.data.resumeTracks.find(t=>t?.key===proof.key):null,receipt=Array.isArray(stored?.receipts)?stored.receipts.find(r=>r?.job===j.id):null;
 if(!receipt||!same(receipt,proof.receipt))return null;
 const track=videoTracks({...v.data,jobs:[]},now).find(t=>t.key===proof.key);if(!track||!same(track,stored)||!validateRetainedTrack(v,track,p.videoSource,now))return null;
 if(j.metadata.pageRelation!==undefined&&!validPageRelation(j.metadata.pageRelation,id,j.finishedAt))return null;
 const pageRelation=j.metadata.pageRelation?structuredClone(j.metadata.pageRelation):null;
 const progress=processingCoverage(track),state={project:p.id,revision:p.revision??0,phase:phase(p),activity:p.activity,title:p.title,lastResult:structuredClone(p.lastResult),job:j.id,identity:id,receipt:proof.receipt,trackKey:track.key,trackBasis:digest(track),event:eventBasis(e),progress,sourceToken:input.sourceToken,...(pageRelation?{pageRelation}:{})};
 return{...state,token:digest(state)};
}
function logMatches(log,s,d){
 const p=d.data.projects.find(p=>p.id===s.project),j=retainedVideoInputs(d,p)?.job;
 return !!j&&['video_processed','video_detail_processed'].includes(log?.type)&&typeof log.id==='string'&&Number.isSafeInteger(log.seq)&&log.seq>0&&log.job===s.job&&log.event===s.event.id&&log.bvid===s.identity.bvid&&same(log.range,s.lastResult.range)&&log.adequacy===s.lastResult.adequacy&&log.summary===j.result.summary&&Number.isFinite(log.at)&&log.at>=s.receipt.at&&log.at<=d.now();
}
// One source gate serves both lifecycle choices and automatic same-part plans.
export const videoProjectSourceState=(d,p,mode='details')=>stateFor(d,p,mode);

// Capture only still-verifiable material. Retirement flags are written only by
// ordinary bounded job/day cleanup, never by a missing-source read or summary.
export function preserveVideoProjectSources(d,{jobs=[],events=[],persist=true}={}){
 if(!Array.isArray(d?.data?.projects)||!d?.videoLifecycleSource?.())return false;
 const before=structuredClone(d.data.projects),retiring=new Set(events);let changed=false;
 try{
  for(const p of d.data.projects){
   if(p.lastResult?.kind!=='video-evidence')continue;
   const s=stateFor(d,p,'details');
   if(!s){
    // If a known-bad live source is about to leave the bounded windows, retain
    // its invalidation. Otherwise removing it could expose an older good copy.
    const old=p.videoSource,losing=old&&(retiring.has(old.event?.id)||jobs.some(id=>old.receipts?.some(row=>row.receipt?.job===id)));
    const revoked=losing?revokeRetainedVideoSource(old,d.now()):null;
    if(revoked&&!same(revoked,old)){p.videoSource=revoked;changed=true;}
    continue;
   }
   let capsule=sealVideoSource(d,p,s);if(!capsule){
    const old=p.videoSource,losing=old&&(retiring.has(old.event?.id)||jobs.some(id=>old.receipts?.some(row=>row.receipt?.job===id)));
    const revoked=losing?revokeRetainedVideoSource(old,d.now()):null;
    if(revoked&&!same(revoked,old)){p.videoSource=revoked;changed=true;}
    continue;
   }
   const ownJobs=jobs.filter(id=>capsule.receipts.some(row=>row.receipt.job===id));
   capsule=markRetiredVideoSource(capsule,{jobs:ownJobs,eventId:retiring.has(p.lastResult.event)?p.lastResult.event:undefined},d.now());
   if(capsule&&!same(capsule,p.videoSource)){p.videoSource=capsule;changed=true;}
  }
  if(changed&&persist)d.save();return changed;
 }catch(error){d.data.projects=before;throw error;}
}
export function videoProjectSourcesView(video,diary){
 if(!diary)return{};const d={...diary,videoLifecycleSource:()=>video,now:()=>video.now()};
 return Object.fromEntries((d.data.projects??[]).filter(p=>p.lastResult?.kind==='video-evidence').map(p=>{
  const input=retainedVideoInputs(d,p),s=stateFor(d,p,'details');
  const reason=input.reason==='revoked'?'source-revoked':['source-unavailable','job-missing','event-missing'].includes(input.reason)?'source-missing':'source-invalid';
  const stopped=phase(p)!=='active',canOffer=!stopped||explicitResumeOn(d)&&!eventList(d).some(e=>e.status==='active'&&linked(e,p.id));
  const next=s&&canOffer&&resumeOn(video.settings())?crossPartCandidate(video,diary,p,s):null;
  return[p.id,{status:s?(input.mode==='retained'?'retained':'live'):'unavailable',...(s?{}:{reason}),canContinue:!!s&&!stopped&&resumeAllowed(d,s),crossPart:next?{part:next.identity.part,cid:next.identity.cid,canConsider:!stopped,...(stopped?{requiresResume:true}:{})}:null}];
 }));
}
const resumeFor=s=>({version:1,key:s.trackKey,identity:structuredClone(s.identity),basis:s.trackBasis,next:structuredClone(s.progress.next),project:s.project});
function resumeAllowed(d,s){const v=d.videoLifecycleSource?.();return !!s.progress.next&&s.progress.next.end-s.progress.next.start>=5&&resumeOn(v?.settings?.()??{});}
const explicitResumeOn=d=>continuityOn(d.controls(),'lifeProjectContinuityEnabled')&&continuityOn(d.controls(),'lifeProjectLifecycleEnabled');
function lifecycleResumeFor(d,p,s){
 const v=d.videoLifecycleSource?.();if(!s||!explicitResumeOn(d)||!resumeOn(v?.settings?.()??{}))return null;
 // A remaining same-part gap keeps priority, including an unusably short gap.
 return s.progress.next?(resumeAllowed(d,s)?resumeFor(s):null):crossPartCandidate(v,d,p,s);
}
export function captureVideoLifecycle(d,projects,events,mode){
 const snapshot={version:1,mode,projects:{}},rows=projects.map(p=>({...p}));
 if(!['recap','details'].includes(mode))return{snapshot,projects:rows};
 for(const row of rows){const p=d.data.projects.find(p=>p.id===row.id),s=stateFor(d,p,mode);if(!s)continue;
  const logs=mode==='recap'?events.filter(e=>logMatches(e,s,d)).map(e=>({id:e.id,token:digest(e)})):[];
  const activities=mode==='details'?events.flatMap(given=>{const e=eventList(d).find(e=>e.id===given.id);return e&&e.status==='planned'&&e.start>d.now()&&e.activity===p.activity?[{id:e.id,token:digest(eventBasis(e))}]:[];}):[];
  row.videoState={bvid:s.identity.bvid,part:s.identity.part,range:structuredClone(s.lastResult.range),next:structuredClone(s.progress.next),status:phase(p),sampled:true,workCompleted:false};
  const resume=phase(p)!=='active'?lifecycleResumeFor(d,p,s):null;
  if(resume&&!eventList(d).some(e=>e.status==='active'&&linked(e,p.id)))row.videoResume={bvid:resume.identity.bvid,part:resume.identity.part,range:structuredClone(resume.next),...(resume.kind==='next-part'?{kind:'next-part',fromPart:s.identity.part}:{})};
  snapshot.projects[p.id]={state:s,logs,activities,publicToken:digest(row)};
 }
 return{snapshot,projects:rows};
}
function current(d,p,snap,payload,mode){
 const held=payload.videoLifecycle?.version===1&&payload.videoLifecycle.mode===mode&&payload.videoLifecycle.projects?.[p.id],live=stateFor(d,p,mode);
 if(!held||!live||held.publicToken!==digest(snap)||held.state.token!==live.token)invalid();return{held,s:live};
}
export function validateVideoRecap(d,p,snap,log,payload){
 const{held,s}=current(d,p,snap,payload,'recap');if(phase(p)!=='active'||!held.logs.some(x=>x.id===log?.id&&x.token===digest(log))||!logMatches(log,s,d))invalid();
 // The processed source slot may still be active. Another current slot may not.
 if(eventList(d).some(e=>e.id!==s.event.id&&e.status==='active'&&linked(e,p.id)))throw Error('STALE_PROJECT_ACTIVITY');
 return{kind:'video-recap',log:log.id,seq:log.seq,event:s.event.id,day:log.day,job:s.job,receipt:s.receipt.hash};
}
export function validateVideoResume(d,p,snap,given,detail,event,payload){
 const{held,s}=current(d,p,snap,payload,'details'),resume=lifecycleResumeFor(d,p,s);
 if(!['paused','ended'].includes(phase(p))||!given||!detail||!event||!held.activities.some(x=>x.id===event.id&&x.token===digest(eventBasis(event)))||event.status!=='planned'||event.start<=d.now()||event.activity!==p.activity||given.activity!==p.activity||clean(detail.title,45)!==p.title||!resume||event.videoResume&&event.videoResume.project!==p.id||event.continuation&&event.continuation.id!==p.id||event.videoProjectId&&event.videoProjectId!==p.id||event.projectId&&event.projectId!==p.id)invalid();
 if(eventList(d).some(e=>e.status==='active'&&linked(e,p.id)))throw Error('STALE_PROJECT_ACTIVITY');
 if(!snap.videoResume)invalid();
 return{source:{kind:'video-details',event:event.id,day:payload.day.key,generation:payload.generation,job:s.job,receipt:s.receipt.hash},resume,evidence:{part:s.identity.part,ranges:s.progress.ranges.slice(0,6),next:structuredClone(resume.next),...(resume.kind==='next-part'?{kind:'next-part',targetPart:resume.identity.part}:{}),sampled:true,workCompleted:false}};
}
// Called only after the already validated explicit phase change, within the
// diary's rollback/save boundary. Never mutate or relabel the input snapshot.
export function rebindVideoResume(d,p,resume){
 if(resume.kind!=='next-part')return resume;
 const current=lifecycleResumeFor(d,p,stateFor(d,p,'details'));
 const withoutBasis=x=>{const{basis,...rest}=x;return rest;};
 if(phase(p)!=='active'||!current||!same(withoutBasis(current),withoutBasis(resume)))invalid();
 return current;
}
// Bind by the checked identity/project before the ordinary title-based attach.
export function bindVideoResume(event,p,resume,evidence){
 event.projectId=p.id;event.videoProjectId=p.id;event.videoResume=structuredClone(resume);
 event.continuation={id:p.id,activity:p.activity,type:p.type??'',title:p.title,phase:'active',revision:p.revision,lastResult:{event:p.lastResult.event,kind:p.lastResult.kind,text:p.lastResult.text,at:p.lastResult.at,range:structuredClone(p.lastResult.range),adequacy:p.lastResult.adequacy},nextGoal:p.nextGoal??'',videoEvidence:structuredClone(evidence)};
}
