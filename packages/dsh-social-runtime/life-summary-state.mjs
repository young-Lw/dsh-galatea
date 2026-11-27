// Life summaries describe experience; the project JSON alone decides whether a
// project may be scheduled. No text classification, model call, or state write.
import{clean,digest}from'./expansion-common.mjs';
import{projectPhase}from'./project-lifecycle.mjs';

const LONG_EVENTS=new Set(['completed','interrupted','video_processed','video_detail_processed','video_slot_ended']);
const rows=d=>Array.isArray(d?.data?.projects)?d.data.projects:[];
const version=d=>d?.data?.projectLifecycleVersion??0;
const range=value=>Number.isFinite(value?.start)&&Number.isFinite(value?.end)&&value.start>=0&&value.end>value.start?{start:value.start,end:value.end}:undefined;
const ordered=d=>rows(d).slice().sort((a,b)=>String(a?.id??'').localeCompare(String(b?.id??'')));
const clip=(text,max)=>String(text??'').slice(0,Math.max(0,max)).replace(/[\uD800-\uDBFF]$/,'');

export const isLifeLongEvent=e=>LONG_EVENTS.has(e?.type);

function publicState(p){
 if(!p||typeof p.id!=='string'||!p.id||p.id.length>96||!clean(p.title,45))return null;
 const state={id:p.id,title:clean(p.title,45),phase:projectPhase(p),revision:p.revision??0};
 const last=p.lastResult;
 if(last&&typeof last==='object'){
  state.last={kind:clean(last.kind,28)};
  if(last.kind==='video-evidence'){
   const savedRange=range(last.range);
   state.last.video={...(typeof last.bvid==='string'?{bvid:clean(last.bvid,20)}:{}),...(Number.isSafeInteger(p.videoIdentity?.part)&&p.videoIdentity.part>0?{part:p.videoIdentity.part}:{}),...(savedRange?{range:savedRange}:{}),sampled:true,workCompleted:false};
  }
 }
 return state;
}

// The fingerprint covers all retained project records, including source/range
// changes not accompanied by a lifecycle version bump. Only the small public
// projection belongs in an existing model payload; the fingerprint stays local.
export function captureLifeSummaryState(d){
 const projects=ordered(d);
 return{version:1,lifecycleVersion:version(d),fingerprint:digest({lifecycleVersion:version(d),projects}),projectStates:projects.map(publicState).filter(Boolean).slice(0,12)};
}

export function lifeSummaryStateCurrent(d,snapshot){
 if(!snapshot||snapshot.version!==1||typeof snapshot.fingerprint!=='string'||!Array.isArray(snapshot.projectStates))return false;
 const current=captureLifeSummaryState(d);
 return snapshot.lifecycleVersion===current.lifecycleVersion&&snapshot.fingerprint===current.fingerprint&&digest(snapshot.projectStates)===digest(current.projectStates);
}

// Legacy payloads had no snapshot. Their original version/source checks still
// apply at the call site; this helper never retroactively certifies old text.
export function assertLifeSummaryState(d,snapshot){
 if(snapshot===undefined)return;
 if(!lifeSummaryStateCurrent(d,snapshot))throw Error('STALE_LIFE_PROJECT_STATE');
}

function currentLines(d,{ranges=true,fullTitle=false}={}){
 return rows(d).filter(p=>p&&typeof p==='object').sort((a,b)=>{
  const priority=p=>p?.lifecycle?0:projectPhase(p)!=='active'?1:2;
  return priority(a)-priority(b)||(b.updatedAt??0)-(a.updatedAt??0)||String(a.id??'').localeCompare(String(b.id??''));
 }).flatMap(p=>{
  const row=publicState(p);if(!row)return[];
  const label={active:'可继续安排',paused:'暂歇，不自动续接',ended:'阶段收尾，非作品完成'}[row.phase];
  const r=row.last?.video?.range;
  return[clip(row.title,fullTitle?45:22)+'：'+label+(ranges&&r?'；采样'+r.start+'–'+r.end+'秒':'')];
 });
}

// Ordinary turns get a small current-state cue. The existing state tool can
// expose the complete retained list; omissions never authorize old plans.
export function lifeProjectStateView(d,maxChars=900){
 const cap=Math.max(0,Math.min(1200,Math.trunc(maxChars)||0)),lines=currentLines(d,{ranges:false,fullTitle:true});if(!cap||!lines.length)return'';
 const heading='[当前项目选择，非作品完成] ',omitted='；未列项目须用现有生活状态工具核对，不凭旧摘要续接';let value=heading,count=0;
 for(const line of lines){const next=value+(count?'；':'')+line;if(next.length+(count+1<lines.length?omitted.length:0)>cap)break;value=next;count++;}
 return clip(count?(value+(count<lines.length?omitted:'')):'[有未列项目；须核对当前状态，不凭旧摘要续接]',cap);
}

// Render at read time, never rewrite the saved free summary. Reserve most of
// the caller's existing cap for historical experience; show only a few current
// choices and explicitly mark omission. A stale binding concerns project state,
// not the truth of every historical observation or unrelated memory.
export function lifeSummaryView(d,summary,maxChars=1600){
 const cap=Number.isSafeInteger(maxChars)&&maxChars>0?Math.min(maxChars,1600):0;
 if(!cap)return'';
 const text=typeof summary==='string'?summary:typeof summary?.text==='string'?summary.text:'';
 const lines=currentLines(d);
 if(!lines.length)return clip(text,cap);
 const stateCap=Math.floor(cap*.4),heading='[当前项目；不是作品完成证明] ',omitted='；其余项目以当前状态表为准';
 let current='',count=0;
 for(const line of lines.slice(0,6)){
  const next=heading+(count?current.slice(heading.length)+'；':'')+line;
  if(next.length+(count+1<lines.length?omitted.length:0)>stateCap)break;
  current=next;count++;
 }
 if(!count)current=clip('[当前项目安排以项目状态表为准]',stateCap);
 else if(count<lines.length)current+=omitted;
 const bound=typeof summary==='object'&&lifeSummaryStateCurrent(d,summary?.summaryState);
 const history=bound?'[历史体验；项目安排以上表为准] ':'[历史体验；项目状态未同步时以上表为准] ';
 const prefix=current+'\n'+history;
 return clip(prefix+clip(text,cap-prefix.length),cap);
}
