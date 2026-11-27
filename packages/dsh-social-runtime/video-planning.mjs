// Bounded overview and evidence-directed detail planning; no model/network access.
export const VIDEO_FRAME_CAP=40;
const normalizedMaintenance=new WeakMap(),actions=new Set(['add','refine','replace','withdraw','open','review','sameAs','resolve']),kinds=new Set(['visual','audio','range']);
const validGap=g=>['visual','audio','range'].includes(g?.kind)&&Number.isFinite(g.start)&&Number.isFinite(g.end)&&g.end>g.start&&Number.isFinite(g.help)&&g.help>=0&&g.help<=1;
// Counts and small enum-only samples are constructed from the actual arrays.
// A model-authored maintenanceInput field never participates in this receipt.
function inputField(value,limit,field,filter=()=>true){
 const input=value===undefined?'absent':Array.isArray(value)?'array':'invalid',submitted=input==='array'?value.length:input==='absent'?0:null,prefix=input==='array'?(limit===null?value.length:Math.min(value.length,limit)):0;
 const kept=limit===null?prefix:input==='array'?value.slice(0,prefix).filter(filter).length:0,items=[];let normalizedIndex=0;
 for(let index=0;input==='array'&&index<Math.min(value.length,8);index++){
  const v=value[index],inside=index<prefix,valid=inside&&(limit===null||filter(v)),status=!inside?'capacity-cut':valid?'prefix-retained':'format-rejected';
  items.push({index,...(field==='gaps'?{kind:kinds.has(v?.kind)?v.kind:'invalid'}:{action:actions.has(v?.action)?v.action:'invalid'}),status,...(inside&&valid?{normalizedIndex:normalizedIndex++}:{})});
 }
 return{input,limit,submitted,prefix,normalized:kept,capacityCut:submitted===null?0:submitted-prefix,formatRejected:prefix-kept,items,unlisted:submitted===null?0:submitted-items.length};
}
function maintenanceInput(value,origin){return{version:1,origin,observations:inputField(value.observations,3,'observations'),questions:inputField(value.questions,2,'questions'),gaps:inputField(value.gaps,origin==='normalization'?6:null,'gaps',origin==='normalization'?validGap:undefined)};}
export function videoMaintenanceInput(result){return structuredClone(normalizedMaintenance.get(result)??maintenanceInput(result,'merge-only'));}
export function overviewTimes(range,controls={},scenes=[]){
 const span=range.end-range.start,base=Math.max(9,Math.min(27,controls.videoFrames??9));
 const desired=controls.videoAdaptive===false?base:Math.max(base,span<=120?9:span<=600?18:27);
 const n=Math.min(desired,Math.max(9,controls.videoFrameBudget??40)),result=[];
 for(let i=0;i<n;i++){
  const lo=range.start+span*i/n,hi=range.start+span*(i+1)/n;
  let t=i===0?range.start+Math.min(.25,span/100):i===n-1?range.end-Math.min(.25,span/100):(lo+hi)/2;
  if(i>0&&i<n-1){const candidates=scenes.filter(s=>Number.isFinite(s)&&s>=lo&&s<hi);if(candidates.length)t=candidates.reduce((a,b)=>Math.abs(a-t)<Math.abs(b-t)?a:b);}
  const v=Math.round(t*1000)/1000;if(v>=range.start&&v<range.end&&!result.some(p=>Math.abs(p-v)<.03))result.push(v);
 }
 return result;
}
export function detailPlan(result,job,controls={},scenes=[]){
 const maxRounds=controls.videoExtraRounds??2,used=job.detailRounds??0;
 if(used>=maxRounds)return{times:[],reason:'round-budget'};
 const cap=Math.min(4,Math.max(0,(controls.videoFrameBudget??40)-job.frameTimes.length));
 if(!cap)return{times:[],reason:'frame-budget'};
 const level=controls.videoDetailLevel??'balanced',threshold={economy:.8,balanced:.5,thorough:.2}[level]??.5;
 const inRange=t=>Number.isFinite(t)&&t>=job.range.start&&t<job.range.end;
 const visual=(result.gaps??[]).filter(g=>g.kind==='visual'&&g.help>=threshold);
 // Legacy explicit detail times remain accepted; typed audio/range gaps never become frames.
 const explicit=(result.detailTimes??[]).filter(inRange).filter(t=>!result.gaps?.length||visual.some(g=>t>=g.start&&t<=g.end));
 const candidates=[...explicit];
 for(const g of visual){const lo=Math.max(job.range.start,g.start),hi=Math.min(job.range.end,g.end);if(hi<=lo)continue;
  const known=job.frameTimes.filter(t=>t>=lo&&t<=hi).sort((a,b)=>a-b),edges=[lo,...known,hi];let best=[lo,hi],gap=-1;
  for(let i=1;i<edges.length;i++)if(edges[i]-edges[i-1]>gap){gap=edges[i]-edges[i-1];best=[edges[i-1],edges[i]];}
  candidates.push((best[0]+best[1])/2,...scenes.filter(t=>t>=lo&&t<hi));
 }
 const times=[];for(const t of candidates){if(inRange(t)&&!job.frameTimes.some(p=>Math.abs(t-p)<.3)&&!times.some(p=>Math.abs(t-p)<.3))times.push(Math.round(t*1000)/1000);if(times.length>=cap)break;}
 return{times,reason:times.length?'evidence-gap':'no-visual-gap',level,threshold};
}
export function normalizeEvidence(v,range){
 const trim=(s,n)=>String(s??'').slice(0,n);
 if(typeof v.summary!=='string'||!v.summary.trim()||v.summary.length>1400||!Array.isArray(v.caveats)||!Array.isArray(v.detailTimes))throw Object.assign(new Error('VIDEO_MODEL_INVALID'),{code:'VIDEO_MODEL_INVALID'});
 const gaps=(Array.isArray(v.gaps)?v.gaps:[]).slice(0,6).flatMap(g=>{
  if(!validGap(g))return[];
  return[{kind:g.kind,start:g.start,end:g.end,help:g.help,reason:trim(g.reason,120),...(typeof g.questionId==='string'&&/^q[a-f0-9]{16}$/.test(g.questionId)?{questionId:g.questionId}:{})}];
 });
 const normalized={summary:trim(v.summary,1200),caveats:v.caveats.slice(0,6).map(s=>trim(s,150)),topics:(v.topics??[]).slice(0,5).map(s=>trim(s,40)),
  detailTimes:v.detailTimes.filter(t=>Number.isFinite(t)&&t>=range.start&&t<range.end).slice(0,6),gaps,interestSignals:Array.isArray(v.interestSignals)?v.interestSignals.slice(0,2):[],...(Array.isArray(v.observations)?{observations:v.observations.slice(0,3)}:{}),...(Array.isArray(v.questions)?{questions:v.questions.slice(0,2)}:{}),
  ...(v.curiosity&&typeof v.curiosity==='object'&&!Array.isArray(v.curiosity)&&JSON.stringify(v.curiosity).length<=960?{curiosity:v.curiosity}:{})};
 const receipt=maintenanceInput(v,'normalization');normalizedMaintenance.set(normalized,receipt);Object.defineProperty(normalized,'maintenanceInput',{value:structuredClone(receipt),enumerable:true});return normalized;
}
