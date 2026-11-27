// Same-response project receipts describe submission and confirmed authority.
// Summary wording is never parsed into a choice, and this module changes no project.
import{isDeepStrictEqual as same}from'node:util';
import{PROJECT_ACTION_REASONS as REASONS}from'./project-lifecycle.mjs';
const VIDEO=new Set(['看视频','看动画','看纪录片','看电影','看剧']);
const PHASE={pause:'paused',end:'ended',resume:'active'};
const FINAL=new Set(['no_proposal','rejected_format','rejected_source','rejected_stale','rejected_limit','ignored_disabled','unchanged','saved','save_failed','not_saved','request_failed']);
const phase=p=>p?.phase==null?'active':['active','paused','ended'].includes(p.phase)?p.phase:'paused';
const own=(v,key)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.hasOwn(v,key);
function format(x,mode){return !!x&&typeof x==='object'&&!Array.isArray(x)&&typeof x.id==='string'&&!!x.id&&Number.isSafeInteger(x.revision)&&x.revision>=0&&typeof x.source==='string'&&!!x.source&&(mode==='details'?x.action==='resume':['pause','end'].includes(x.action))&&REASONS[x.action]?.includes(x.reason);}
function expectedSource(p,x,payload,mode){
 const video=VIDEO.has(p.activity),held=payload.videoLifecycle?.projects?.[p.id]?.state;
 if(mode==='details')return{kind:video?'video-details':'life-details',event:x.source,day:payload.day?.key,generation:payload.generation,...(video?{job:held?.job,receipt:held?.receipt?.hash}:{})};
 const log=payload.events?.find(e=>e.id===x.source);if(!log)return null;
 return{kind:video?'video-recap':'life-recap',log:log.id,seq:log.seq,event:log.event,day:log.day,...(video?{job:held?.job,receipt:held?.receipt?.hash}:{})};
}
function expected(d,x,payload,mode){
 const p=d.data.projects?.find(p=>p.id===x.id);if(!p)return null;
 return{id:p.id,revision:(p.revision??0)+1,priorPhase:phase(p),phase:PHASE[x.action],action:x.action,reason:x.reason,source:expectedSource(p,x,payload,mode),lastResult:structuredClone(p.lastResult),completedSessions:p.completedSessions,title:p.title,activity:p.activity};
}
function finish(meta){
 if(!meta.items.every(cell=>FINAL.has(cell.row.state??cell.stage)))return;
 meta.finished=true;if(meta.owned)meta.operation.finish();
}
export function prepareLifeProjectOutcomes(d,value,payload,{operation,results=d.results,mode='recap'}={}){
 const op=operation??results.begin('@life',{origin:'life',through:Math.max(0,...(payload.events??[]).map(e=>e.seq??0))}),meta={operation:op,owned:!operation,mode,preparedAt:d.now(),items:[],declared:'missing',finished:false};
 function add(index,stage,{action,proposal}={}){const row=op.row('life_project',{proposed:stage!=='no_proposal'&&stage!=='not_saved'}),cell={index,...(Object.hasOwn(PHASE,action??'')?{action}:{}),row,stage,...(proposal?{expected:expected(d,proposal,payload,mode)}:{})};meta.items.push(cell);if(stage==='awaiting_save')row.wait();else row.end(stage);}
 if(!own(value,'projectUpdates'))add(-1,'not_saved');
 else if(!Array.isArray(value.projectUpdates)||value.projectUpdates.length>2){meta.declared='invalid';add(-1,'rejected_format');}
 else if(!value.projectUpdates.length){meta.declared='empty';add(-1,'no_proposal');}
 else{meta.declared='submitted';for(const[index,x]of value.projectUpdates.entries())add(index,format(x,mode)?'awaiting_save':'rejected_format',{action:x?.action,proposal:format(x,mode)?x:null});}
 finish(meta);return meta;
}
export function lifeProjectFailureStage(error){
 const code=typeof error==='string'?error:String(error?.code??error?.message??'');
 if(code.includes('DISABLED'))return'ignored_disabled';
 if(code.includes('STALE'))return'rejected_stale';
 if(['INVALID_PROJECT_UPDATES','INVALID_LIFE_DETAILS','LIFE_PROJECT_TITLE_CHANGED'].includes(code))return'rejected_format';
 if(code.includes('SOURCE'))return'rejected_source';
 return'not_saved';
}
function saved(cell,data,at){
 const e=cell.expected,p=Array.isArray(data?.projects)?data.projects.find(p=>p?.id===e?.id):null,l=p?.lifecycle;
 return !!e&&!!p&&!!e.source&&Object.values(e.source).every(v=>v!==undefined)&&p.revision===e.revision&&p.phase===e.phase&&p.title===e.title&&p.activity===e.activity&&p.completedSessions===e.completedSessions&&same(p.lastResult,e.lastResult)&&l?.revision===e.revision&&l.action===e.action&&l.reason===e.reason&&same(l.source,e.source)&&Number.isFinite(l.at)&&l.at>=at&&Number.isFinite(p.updatedAt)&&p.updatedAt>=l.at;
}
export function settleLifeProjectOutcomes(meta,stage,{data,error}={}){
 if(!meta||meta.finished)return;
 const rejected=stage==='rejected'?lifeProjectFailureStage(error):FINAL.has(stage)?stage:'not_saved',batchFormat=meta.items.some(cell=>cell.stage==='rejected_format');
 for(const cell of meta.items){
  if(cell.row.state){cell.stage=cell.row.state;continue;}if(cell.stage!=='awaiting_save')continue;
  let outcome=rejected;
  if(stage==='saved')outcome=saved(cell,data,meta.preparedAt)?'saved':'not_saved';
  else if(stage==='rejected'&&batchFormat)outcome='not_saved';
  cell.row.end(outcome);cell.stage=outcome;
 }
 finish(meta);
}
export function lifeProjectOutcome(meta){
 if(!meta)return null;const items=meta.items.slice(0,2).map(cell=>({index:cell.index,...(cell.action?{action:cell.action}:{}),stage:cell.row.state??cell.stage})),stages=items.map(cell=>cell.stage);
 return{declared:meta.declared,items,complete:stages.every(stage=>FINAL.has(stage)),partial:stages.includes('saved')&&stages.some(stage=>!['saved','unchanged','no_proposal'].includes(stage))};
}
