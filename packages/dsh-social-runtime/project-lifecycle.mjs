// Project disposition is a sourced choice, never proof of completing a work.
import{clean,digest}from'./expansion-common.mjs';
import{continuityOn}from'./continuity-controls.mjs';
import{validateVideoRecap,validateVideoResume,bindVideoResume,rebindVideoResume}from'./video-project-lifecycle.mjs';
const VIDEO=new Set(['看视频','看动画','看纪录片','看电影','看剧']);
export const PROJECT_ACTION_REASONS=Object.freeze({pause:Object.freeze(['take_a_break','change_focus']),end:Object.freeze(['enough_for_now','change_focus']),resume:Object.freeze(['renewed_interest'])});
const REASONS=PROJECT_ACTION_REASONS;
const choiceSchema=actions=>JSON.stringify(Object.fromEntries(actions.map(a=>[a,REASONS[a]])));
export const lifecycleOn=d=>continuityOn(d.controls(),'lifeProjectContinuityEnabled')&&continuityOn(d.controls(),'lifeProjectLifecycleEnabled');
export const projectPhase=p=>p.phase==null?'active':['active','paused','ended'].includes(p.phase)?p.phase:'paused';
export const lifecycleVersion=d=>d.data.projectLifecycleVersion??0;
export function lifecycleProjects(d){return lifecycleOn(d)?d.data.projects.slice().sort((a,b)=>(b.updatedAt??0)-(a.updatedAt??0)).slice(0,6).map(p=>({id:p.id,title:p.title,activity:p.activity,phase:projectPhase(p),revision:p.revision??0,...(p.lastResult?{lastEvent:p.lastResult.event,lastKind:p.lastResult.kind,lastFeeling:clean(p.lastResult.text,90)}:{}),nextGoal:clean(p.nextGoal,60)})):[];}
export function lifecycleSourceToken(payload){return digest([payload.events,payload.projects,payload.lifecycleVersion]);}
export function assertLifecycleCurrent(d,p){if(p.lifecycleVersion!==undefined&&p.lifecycleVersion!==lifecycleVersion(d))throw Error('STALE_PROJECT_LIFECYCLE');}
function proposals(value){if(value.projectUpdates==null)return[];if(!Array.isArray(value.projectUpdates)||value.projectUpdates.length>2)throw Error('INVALID_PROJECT_UPDATES');return value.projectUpdates;}
function change(d,p,x,source){
 const phase={pause:'paused',end:'ended',resume:'active'}[x.action],at=d.now();
 p.phase=phase;p.revision=(p.revision??0)+1;p.updatedAt=at;
 const row={action:x.action,reason:x.reason,at,source,revision:p.revision};p.lifecycle={...row};p.lifecycleHistory=[...(p.lifecycleHistory??[]),row].slice(-8);
 d.data.projectLifecycleVersion=lifecycleVersion(d)+1;
 // A new phase is not a new participation and does not erase the last evidence.
 if(phase!=='active')for(const day of Object.values(d.data.days))for(const e of day.events)if(e.status==='planned'&&e.start>d.now()&&(e.projectId===p.id||e.continuation?.id===p.id||e.videoProjectId===p.id||e.videoResume?.project===p.id)){
  e.status='cancelled';e.cancelReason='project-'+phase;e.projectLifecycleRevision=p.revision;
 }
}
// The short recap uses this batch's completed activity or exact processed video.
// Payloads are held locally; receipt hashes never go to the model.
export function applyLifecycleRecap(d,value,payload){
 const updates=proposals(value);if(!updates.length)return 0;
 if(!payload.lifecycleEnabled||!lifecycleOn(d))throw Error('PROJECT_LIFECYCLE_DISABLED');
 assertLifecycleCurrent(d,payload);if(payload.lifecycleSource!==lifecycleSourceToken(payload))throw Error('INVALID_PROJECT_SOURCE');
 const seen=new Set(),accepted=[];
 for(const x of updates){
  const p=d.data.projects.find(p=>p.id===x?.id),snap=payload.projects?.find(p=>p.id===x?.id),log=payload.events.find(e=>e.id===x?.source);
  const event=log&&Object.values(d.data.days).flatMap(d=>d.events).find(e=>e.id===log.event);
  if(!p||!snap||seen.has(p.id)||!['pause','end'].includes(x.action)||!REASONS[x.action].includes(x.reason)||!Number.isSafeInteger(x.revision)||x.revision!==snap.revision||x.revision!==(p.revision??0)||projectPhase(p)!=='active'||snap.phase!=='active')throw Error('INVALID_PROJECT_SOURCE');
  if(VIDEO.has(p.activity)){const source=validateVideoRecap(d,p,snap,log,payload);seen.add(p.id);accepted.push({p,x,source});continue;}
  if(!log||log.type!=='completed'||!event||event.status!=='completed'||event.end>d.now()||event.projectId!==p.id||VIDEO.has(event.activity)||p.lastResult?.kind!=='simulated-activity'||p.lastResult.event!==event.id||snap.lastEvent!==event.id)throw Error('INVALID_PROJECT_SOURCE');
  if(Object.values(d.data.days).some(day=>day.events.some(e=>e.status==='active'&&e.projectId===p.id)))throw Error('STALE_PROJECT_ACTIVITY');
  seen.add(p.id);accepted.push({p,x,source:{kind:'life-recap',log:log.id,seq:log.seq,event:event.id,day:log.day}});
 }
 for(const{p,x,source}of accepted)change(d,p,x,source);return accepted.length;
}
// Resuming requires an explicitly selected, unstarted detail activity with the
// same title/category. A model repeating an old title alone cannot reactivate it.
export function applyLifecycleDetails(d,value,payload){
 const updates=proposals(value);if(!updates.length)return 0;
 if(!payload.lifecycleEnabled||!lifecycleOn(d))throw Error('PROJECT_LIFECYCLE_DISABLED');
 assertLifecycleCurrent(d,payload);const seen=new Set(),events=new Set(),accepted=[];
 for(const x of updates){
  const p=d.data.projects.find(p=>p.id===x?.id),snap=payload.projects?.find(p=>p.id===x?.id),given=payload.activities.find(e=>e.id===x?.source),detail=value.activities.find(e=>e.id===x?.source),e=payload.day.events.find(e=>e.id===x?.source);
  if(!p||!snap||seen.has(p.id)||events.has(x.source)||x.action!=='resume'||x.reason!=='renewed_interest'||!Number.isSafeInteger(x.revision)||x.revision!==snap.revision||x.revision!==(p.revision??0)||!['paused','ended'].includes(projectPhase(p))||snap.phase!==projectPhase(p))throw Error('INVALID_PROJECT_SOURCE');
  if(VIDEO.has(p.activity)){const{source,resume,evidence}=validateVideoResume(d,p,snap,given,detail,e,payload);seen.add(p.id);events.add(x.source);accepted.push({p,x,source,resume,evidence,event:e});continue;}
  if(!given||!detail||!e||e.status!=='planned'||e.start<=d.now()||VIDEO.has(e.activity)||e.activity!==p.activity||clean(detail.title,45)!==p.title)throw Error('INVALID_PROJECT_SOURCE');
  seen.add(p.id);events.add(x.source);accepted.push({p,x,source:{kind:'life-details',event:e.id,day:payload.day.key,generation:payload.generation}});
 }
 for(const{p,x,source,resume,evidence,event}of accepted){change(d,p,x,source);if(resume)bindVideoResume(event,p,rebindVideoResume(d,p,resume),evidence);}return accepted.length;
}
export function lifecycleCompact(d){
 const rows=d.data.projects.filter(p=>projectPhase(p)!=='active').slice(-12);
 return rows.length?'\n[已保存的项目选择，优先于旧生活摘要；不是作品完成证据] '+rows.map(p=>clean(p.title,45)+'：'+(projectPhase(p)==='paused'?'暂时搁置':'本阶段收尾')+'，不自动续接').join('；'):'';
}
export const LIFECYCLE_DETAIL_PROMPT=' action到允许reason的完整映射：'+choiceSchema(['resume'])+'。无建议明确projectUpdates:[]；非法配对会拒绝本批，不会自动改成别的动作。 lifecycleEnabled为真时，可选projectUpdates最多2项 {id:给定project的id,revision:给定revision,action:"resume",source:给定待细化活动id,reason:"renewed_interest"}。只在你确实想重新接起paused/ended项目时使用，活动必须尚未开始、同activity和同title。视频须有给定videoResume：默认续同BV/分P的未处理range；kind为next-part才可恢复到其给定part/range，该相邻分P尚未观看，不是剧情下一集。标题不能证明分页关系。这只是重新安排，不是补做离线内容或完成作品。不必恢复，仍可探索。未显式resume的搁置/收尾项目不自动关联。';
export const LIFECYCLE_SHORT_PROMPT=' action到允许reason的完整映射：'+choiceSchema(['pause','end'])+'。先选想做的action，再只从该action对应数组选reason；无建议明确projectUpdates:[]。非法配对会拒绝本批，不会自动改动作。 lifecycleEnabled为真时，可选projectUpdates最多2项 {id:给定project的id,revision:给定revision,action:"pause"或"end",source:本批日志id,reason:枚举}。只对本批有最新已参与事件的active项目决定，非视频用completed日志；视频须project有videoState且匹配本批video_processed或video_detail_processed日志，只有实际片段证据，不是整部看完。take_a_break表示歇歇，change_focus表示换方向，enough_for_now表示本阶段够了；动作与原因须按映射整对提交。不为凑建议每次变更，也不要所有旧项目永远续接。end仅指本阶段不再安排，不证明通关、读完、做成作品。错过、离线、视频采样和标题都不能作完成依据，不提出作品完成状态。不要由别人未回复推断自己不喜欢。无合适依据留空；summary要如实区分项目选择与活动/作品完成，已有projectStates中paused/ended不当成仍在续接。';
