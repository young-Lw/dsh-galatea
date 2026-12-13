import {clean,digest,roll} from './expansion-common.mjs';
import {continuityOn,continuityConfig} from './continuity-controls.mjs';
import{videoIdentity}from'./video-continuation.mjs';
import {projectPhase} from './project-lifecycle.mjs';
export const VIDEO_ACTIVITIES=['看视频','看动画','看纪录片','看电影','看剧'];
const idFor=(activity,title)=>'p'+digest([activity,title]);
export const projectOn=diary=>continuityOn(diary.controls(),'lifeProjectContinuityEnabled');
export function normalizeProjects(data){
 const rows=Array.isArray(data.projects)?data.projects:[];
 data.projects=rows.filter(p=>p&&clean(p.title,45)).slice(-12).map(p=>({...p,id:p.id??idFor(p.activity??'',clean(p.title,45)),revision:p.revision??0}));
}
export function projectBrief(p){return{id:p.id,activity:p.activity??'',type:p.type??'',title:p.title,...(p.videoEvidence?{videoEvidence:p.videoEvidence}:{}),phase:projectPhase(p),lastResult:p.lastResult?{event:p.lastResult.event,kind:p.lastResult.kind,text:p.lastResult.text,at:p.lastResult.at,...(p.lastResult.range?{range:p.lastResult.range}:{}),...(p.lastResult.adequacy?{adequacy:p.lastResult.adequacy}:{})}:null,nextGoal:p.nextGoal??'',revision:p.revision??0};}
// A draw only replaces some existing activity slots. Always reserve an exploratory
// slot when there are at least two; never create extra activities or model calls.
// Keep the scheduled rest itself. Never erase an already assigned project
// or convert a continuation into a forum slot during an upgrade.
const reserveRest=(diary,activity)=>activity==='发呆休息' && diary.controls().forumReadingEnabled===true;
export function continuationChoices(diary,dayKey,count,catalog){
 if(!projectOn(diary)||!count)return[];
 const ratio=continuityConfig(diary.controls()).lifeContinuationRatio;
 // A video title/range does not prove progress in a whole series. Such projects
 // remain readable evidence; automatic episode continuation is a later stage.
 const available=[...diary.data.projects.filter(p=>projectPhase(p)==='active'&&p.lastResult&&p.nextGoal&&!reserveRest(diary,p.activity)&&!VIDEO_ACTIVITIES.includes(p.activity)&&catalog.some(c=>c.label===p.activity)),...(diary.videoResumeProjects?.()??[])];
 const ordered=available.sort((a,b)=>roll(diary.data.seed,dayKey+a.id)-roll(diary.data.seed,dayKey+b.id));
 const slots=[];for(let i=0;i<count;i++)if(roll(diary.data.seed,dayKey+'continue'+i)<ratio)slots.push(i);
 const cap=count>1?count-1:1;
 return slots.slice(0,Math.min(cap,2,ordered.length)).map((slot,i)=>({slot,project:ordered[i]}));
}
export function attachProject(diary,event,value){
 if(!projectOn(diary))return;
 if(reserveRest(diary,event.activity)&&event.interruptible&&!event.busy&&!event.projectId&&
    !event.continuation&&!event.video&&!event.videoResume)return;
 let p=event.continuation?diary.data.projects.find(p=>p.id===event.continuation.id):null;
 if(p&&p.title!==event.title)throw Error('LIFE_PROJECT_TITLE_CHANGED');
 p??=diary.data.projects.find(p=>p.title===event.title&&(!p.activity||p.activity===event.activity));
 if(p&&projectPhase(p)!=='active')return;
 // Preserve stopped projects and their provenance. A new exploratory activity
 // can stay unbound when all bounded slots are protected.
 if(!p&&diary.data.projects.length>=12){const linked=new Set(Object.values(diary.data.days).flatMap(d=>d.events.filter(e=>['planned','active'].includes(e.status)).map(e=>e.projectId??e.continuation?.id)));const replace=diary.data.projects.filter(p=>projectPhase(p)==='active'&&!linked.has(p.id)).sort((a,b)=>(a.updatedAt??0)-(b.updatedAt??0))[0];if(!replace)return;diary.data.projects=diary.data.projects.filter(p=>p!==replace);}
 if(!p){p={id:idFor(event.activity,event.title),title:event.title,activity:event.activity,topic:clean(value.topic,30)||event.activity,type:event.type,completedSessions:0,progress:'新计划，暂无已确认进度',revision:0};diary.data.projects.push(p);}
 Object.assign(p,{activity:p.activity??event.activity,type:event.type,nextGoal:event.goal||p.nextGoal||'',updatedAt:diary.now()});event.projectId=p.id;
 // Preserve linked projects first; otherwise bound the least recently touched data.
 if(diary.data.projects.length>12){const linked=new Set(Object.values(diary.data.days).flatMap(d=>d.events.filter(e=>['planned','active'].includes(e.status)).map(e=>e.projectId)));diary.data.projects.sort((a,b)=>Number(linked.has(a.id))-Number(linked.has(b.id))||(a.updatedAt??0)-(b.updatedAt??0));diary.data.projects=diary.data.projects.slice(-12);}
 return p;
}
export function completeLifeProject(diary,event){
 if(!projectOn(diary)||event.status!=='completed'||event.projectProgressRecorded)return false;
 const stored=Object.values(diary.data.days).flatMap(d=>d.events).find(e=>e===event);
 if(!stored||event.end>diary.now())return false;
 // Video activities require actual video processing, independently recorded below.
 if(VIDEO_ACTIVITIES.includes(event.activity))return false;
 const p=diary.data.projects.find(p=>p.id===event.projectId);if(!p||projectPhase(p)!=='active')return false;
 event.projectProgressRecorded=true;p.completedSessions=(p.completedSessions??0)+1;
 p.progress=`已确认参与${p.completedSessions}次相关活动，不代表作品或目标已完成`;
 p.lastResult={event:event.id,at:diary.now(),kind:'simulated-activity',text:'本次虚构日常已参与，具体目标结果尚未确认'};
 p.updatedAt=diary.now();p.revision++;return true;
}
export function applyProjectExperiences(diary,value,payload){
 if(!projectOn(diary)||!continuityOn(diary.controls(),'lifeExperienceEnabled'))return;
 for(const x of(Array.isArray(value.experiences)?value.experiences:[]).slice(0,2)){
  const log=payload.events.find(e=>e.type==='completed'&&e.event===x.event);
  if(!log||VIDEO_ACTIVITIES.includes(log.activity))continue;
  const p=diary.data.projects.find(p=>p.lastResult?.event===x.event&&p.lastResult.kind==='simulated-activity');
  if(!p||projectPhase(p)!=='active'||p.lastResult.enriched||!clean(x.detail,90))continue;
  p.lastResult.text=clean(x.detail,90);p.lastResult.enriched=true;
  if(clean(x.next,60))p.nextGoal=clean(x.next,60);
  p.revision++;p.updatedAt=diary.now();
 }
}
export function recordVideoProject(diary,job){
 if(!projectOn(diary)||!job.autonomous||job.status!=='done'||!job.result?.summary||!job.coverage||!job.metadata?.bvid||!(job.frameTimes?.length||job.coverage.transcriptSelection?.selected>0&&['bilibili-subtitles','local-sensevoice-asr','local-paraformer-asr'].includes(job.coverage.transcriptSource)))return false;
 const e=Object.values(diary.data.days).flatMap(d=>d.events).find(e=>e.id===job.eventId);
 if(!e||!VIDEO_ACTIVITIES.includes(e.activity)||e.video?.status!=='processed'||e.video.bvid!==job.metadata.bvid)return false;
 const title=clean(job.metadata.title,45),identity=videoIdentity(job.metadata),id=identity?'pv'+digest(identity):'pv'+digest(job.metadata.bvid);let p=diary.data.projects.find(p=>p.id===id)??(identity?diary.data.projects.find(p=>p.videoIdentity&&digest(p.videoIdentity)===digest(identity)||job.resume?.kind!=='next-part'&&job.resume?.project===p.id&&digest(job.resume.identity)===digest(identity)):null);
 if(!p&&diary.data.projects.length>=12){const replace=diary.data.projects.filter(p=>projectPhase(p)==='active'&&!Object.values(diary.data.days).some(d=>d.events.some(e=>['planned','active'].includes(e.status)&&(e.projectId===p.id||e.continuation?.id===p.id||e.videoProjectId===p.id||e.videoResume?.project===p.id)))).sort((a,b)=>(a.updatedAt??0)-(b.updatedAt??0))[0];if(!replace)return false;diary.data.projects=diary.data.projects.filter(p=>p!==replace);}
 if(!p){p={id,title,activity:e.activity,type:'B站公开视频',completedSessions:0,revision:0};diary.data.projects.push(p);}
 const key=digest([job.id,job.range,job.frameTimes,job.coverage.adequacy]);
 p.videoReceipts??=[];if(p.videoReceipts.includes(key))return false;
 // Repeat fine reading of the same task adds evidence, not a new session.
 if(!p.videoJobs?.includes(job.id)){p.completedSessions++;p.videoJobs=[...(p.videoJobs??[]),job.id].slice(-40);}
 p.videoReceipts=[...p.videoReceipts,key].slice(-64);
 if(identity)p.videoIdentity=identity;if(job.resumeProgress)p.videoProgress=structuredClone(job.resumeProgress);
 p.lastResult={event:job.eventId,job:job.id,at:job.finishedAt??diary.now(),kind:'video-evidence',text:clean(job.result.summary,150),range:job.range,adequacy:job.coverage.adequacy,bvid:job.metadata.bvid};
 p.nextGoal=p.videoProgress?.next?'下次可接着理解同一分P尚未处理的范围；不是完整观看':'若仍有兴趣，另选相关内容；不推定已看完整部作品';p.progress='已有视频片段的采样证据，不等于完整观看或作品进度';p.updatedAt=diary.now();p.revision++;e.videoProjectId=p.id;
 diary.data.projects=diary.data.projects.slice(-12);return true;
}
