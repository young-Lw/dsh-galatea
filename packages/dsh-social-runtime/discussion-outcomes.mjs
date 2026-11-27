// Per-item proposal/confirmation receipts. No chat text, paths or receipts in projections.
import{discussionPartsIntent}from'./discussion-threads.mjs';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const reasonStage=reason=>['source','owner','author','target','scope'].includes(reason)?'rejected_source':['limit','capacity'].includes(reason)?'rejected_limit':['stale','prior','corrected-source','corrections-unavailable'].includes(reason)?'rejected_stale':reason==='disabled'?'ignored_disabled':reason==='duplicate-core'?'unchanged':'rejected_format';
export function blockedDiscussionReview(input,reason){
 const bounded=input&&typeof input==='object'&&!Array.isArray(input)&&Array.isArray(input.points)&&input.points.length>0&&input.points.length<=2;
 return{state:null,status:'rejected',reason:bounded?reason:'format',outcomes:bounded?input.points.map((v,index)=>({index,...(discussionPartsIntent(v)?{partsIntent:discussionPartsIntent(v)}:{}),core:{status:'rejected',reason},parts:v&&typeof v==='object'&&Object.hasOwn(v,'sourceParts')?{status:'rejected',reason}:{status:'not-proposed'}})):[]};
}
export function prepareDiscussionOutcomes(review,{results,key,id,origin='chat',actual=[],operation}={}){
 const op=operation??results.begin(key,{id:id+':discussion',origin,through:Math.max(0,...actual.map(e=>e.seq??0)),sourceAt:Math.max(0,...actual.map(e=>e.receivedAt??e.at??0))});
 const meta={operation:op,owned:!operation,expected:review.state,items:[],finished:false};
 const outcomes=review.outcomes.length?review.outcomes:[{index:-1,core:{status:review.status==='rejected'?'rejected':'not-proposed',reason:review.reason},parts:{status:review.status==='rejected'?'not-evaluated':'not-proposed'}}];
 for(const item of outcomes){
  const entry={index:item.index,id:item.id,...(item.partsIntent?{partsIntent:structuredClone(item.partsIntent)}:{})};
  for(const part of ['core','parts']){
   const v=item[part];if(v.status==='not-evaluated'){entry[part]={stage:'not-evaluated'};continue;}
   const row=op.row(part==='core'?'discussion':'discussion_parts',{proposed:v.status!=='not-proposed'});
   const unsubmitted=part==='parts'&&v.status==='not-proposed'&&['deferred','missing'].includes(entry.partsIntent?.status),stage=v.status==='proposed'?'awaiting_send':v.status==='not-proposed'?unsubmitted?'not_saved':'no_proposal':v.status==='unchanged'?'unchanged':reasonStage(v.reason==='core-rejected'?item.core.reason:v.reason);
   entry[part]={row,stage};if(stage==='awaiting_send')row.trace(stage);else row.end(stage);
  }
  meta.items.push(entry);
 }
 finish(meta);return meta;
}
function finish(meta){if(meta.items.every(e=>[e.core,e.parts].every(p=>p.stage!=='awaiting_send'))){meta.finished=true;if(meta.owned)meta.operation.finish();}}
export function settleDiscussionOutcomes(meta,stage,{state}={}){
 if(!meta||meta.finished)return;
 for(const item of meta.items){
  const expected=meta.expected?.points?.find(p=>p.id===item.id),actual=state?.points?.find(p=>p.id===item.id);
  for(const part of ['core','parts']){
   const cell=item[part];if(cell.stage!=='awaiting_send')continue;
   let outcome=stage;
   if(stage==='saved')outcome=expected&&actual&&same(expected,actual)&&(part!=='parts'||expected.sourceParts&&same(expected.sourceParts,actual.sourceParts))?'saved':'not_saved';
   cell.row.end(outcome);cell.stage=outcome;
  }
 }
 finish(meta);
}
export function discussionOutcome(proposal){
 const meta=proposal?._discussionReview;if(!meta)return null;
 const items=meta.items.map(e=>({index:e.index,core:e.core.stage,parts:e.parts.stage,...(e.partsIntent?{partsIntent:structuredClone(e.partsIntent)}:{})})),states=items.flatMap(e=>[e.core,e.parts]);
 return{items,complete:meta.finished,partial:states.includes('saved')&&states.some(s=>!['saved','unchanged','no_proposal'].includes(s))};
}
