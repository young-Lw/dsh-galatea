// Bounded, in-process receipts. No text, QQ, paths, secrets or durable state.
import crypto from'node:crypto';
const DAY=86400000,SCOPES=/^(?:private|group):[1-9]\d{4,14}$/;
const TERMINAL=new Set(['no_proposal','rejected_format','rejected_source','rejected_privacy','rejected_stale','rejected_limit','ignored_disabled','unchanged','saved','save_failed','not_saved','request_failed','staged_saved']);
const UNSAVED=new Set(['rejected_format','rejected_source','rejected_privacy','rejected_stale','rejected_limit','ignored_disabled','save_failed','not_saved','request_failed']);
const FIELDS=new Set(['discussion','discussion_parts','profile','shared_profile','fact','group_interest','member_interest','local_group_interest','local_member_interest','life_short','life_long','summary','summary_state','lurking_summary','life_progress','life_project','life_assessment','group_culture','group_index']);
export class LearningResults{
 constructor({now=Date.now,diagnostics}={}){this.now=now;this.diagnostics=diagnostics;this.receipts=new Map();}
 begin(scope,{id=crypto.randomUUID(),origin='chat',through=0,sourceAt=0,publish=true,silent=false}={}){
  if(!SCOPES.test(scope)&&scope!=='@life')publish=false;
  return new LearningOperation(this,scope,{id,origin,through:Number.isSafeInteger(through)&&through>=0?through:0,sourceAt:Number.isFinite(sourceAt)&&sourceAt>=0?Math.min(sourceAt,this.now()):0,publish,silent});
 }
 remember(op,receipt){
  if(!op.meta.publish)return;const old=this.receipts.get(op.scope);
  // Short and long life summaries have independent cursors in the same journal.
  if(old&&op.scope!=='@life'&&old.through>receipt.through)return;
  this.receipts.delete(op.scope);this.receipts.set(op.scope,receipt);
  for(const [key,r]of this.receipts)if(this.now()-r.at>DAY||r.at>this.now())this.receipts.delete(key);
  while(this.receipts.size>128)this.receipts.delete(this.receipts.keys().next().value);
 }
 receipt(scope){const r=this.receipts.get(scope);return r&&this.now()-r.at<=DAY&&r.at<=this.now()?structuredClone(r):null;}
 modelReceipt(scope){
  const r=this.receipt(scope);if(!r)return null;
  const rank=c=>Object.keys(c).some(k=>UNSAVED.has(k))?4:c.staged_saved?3:c.saved?2:1,entries=Object.entries(r.fields).sort((a,b)=>rank(b[1])-rank(a[1]));
  const out={through:r.through,...(r.sourceAt?{sourceAt:r.sourceAt}:{}),fields:Object.fromEntries(entries.slice(0,4)),partial:r.partial,truncated:entries.length>4};
  while(JSON.stringify(out).length>360&&Object.keys(out.fields).length){delete out.fields[Object.keys(out.fields).at(-1)];out.truncated=true;}
  return out;
 }
 snapshot(){return Object.fromEntries([...this.receipts.keys()].flatMap(k=>{const r=this.receipt(k);return r?[[k,r]]:[];}));}
}
export function learningReceiptView(snapshot,scope,now=Date.now()){
 if(!SCOPES.test(scope??'')&&scope!=='@life')return null;
 const r=snapshot?.[scope];if(!r||!Number.isFinite(r.at)||now-r.at>DAY||r.at>now||!Number.isSafeInteger(r.through)||r.through<0)return null;
 const fields={};for(const [field,counts]of Object.entries(r.fields??{})){if(!FIELDS.has(field)||!counts||typeof counts!=='object')continue;for(const [stage,count]of Object.entries(counts))if(TERMINAL.has(stage)&&Number.isSafeInteger(count)&&count>0&&count<=80){fields[field]??={};fields[field][stage]=count;}}
 if(!Object.keys(fields).length)return null;
 return{at:r.at,through:r.through,...(Number.isFinite(r.sourceAt)&&r.sourceAt>=0&&r.sourceAt<=r.at?{sourceAt:r.sourceAt}:{}),fields,partial:r.partial===true};
}
export function attachLearningReceiptDetails(view,snapshot,now=Date.now()){
 if(!view.details)return view;
 return{...view,details:{...view.details,learningResults:learningReceiptView(snapshot,view.selected,now),lifeLearningResults:learningReceiptView(snapshot,'@life',now)}};
}
export function learningResultsPrompt(results,scope){
 const local=results?.modelReceipt(scope),life=results?.modelReceipt('@life');
 return(local?'\n[本会话此前已结算的学习结果；through为当时来源序号，sourceAt为当时消息时间，不证明本批新要求已保存] '+JSON.stringify(local)+'。这是整批类别计数，不能据此确认某个人或某条新提醒已存好；仅可凭已存快照确认对应内容。partial代表部分更新，truncated未列全，隐私拒绝不是磁盘故障。':'')
  +(life?'\n[自己的此前生活整理结果，仅枚举] '+JSON.stringify(life)+'。staged_saved仅表示分段进度，不是完整生活摘要。':'');
}
class LearningOperation{
 constructor(owner,scope,meta){this.owner=owner;this.scope=scope;this.meta=meta;this.rows=[];this.finished=false;}
 row(field,{silent=false,proposed=true}={}){
  if(!FIELDS.has(field)||this.rows.length>=80)throw Error('LEARNING_RESULT_BOUND');
  const row=new LearningRow(this,field,this.rows.length,silent);this.rows.push(row);row.trace('eligible');if(proposed)row.trace('proposed');return row;
 }
 list(field,value,max){
  if(value===undefined||value===null||Array.isArray(value)&&!value.length){this.row(field,{proposed:false}).end('no_proposal');return[];}
  if(!Array.isArray(value)){this.row(field).end('rejected_format');return[];}
  if(value.length>max)this.row(field).end('rejected_limit');
  return value.slice(0,max).map(value=>({value,result:this.row(field)}));
 }
 finish(){
  if(this.finished)return this.value;this.finished=true;
  for(const row of this.rows)if(!row.state)row.end('not_saved');
  const fields={};for(const row of this.rows){fields[row.field]??={};fields[row.field][row.state]=(fields[row.field][row.state]??0)+1;}
  const partial=this.rows.some(r=>r.state==='saved')&&this.rows.some(r=>UNSAVED.has(r.state));
  if(partial)this.owner.diagnostics?.record('partial_saved',{id:this.meta.id,field:'updates',origin:this.meta.origin});
  this.value={at:this.owner.now(),through:this.meta.through,...(this.meta.sourceAt?{sourceAt:this.meta.sourceAt}:{}),fields,partial};
  this.owner.remember(this,this.value);return this.value;
 }
}
class LearningRow{
 constructor(op,field,index,silent){this.op=op;this.field=field;this.id=op.meta.id+':result:'+index;this.silent=silent||op.meta.silent;this.state=null;}
 trace(stage){if(!this.silent)this.op.owner.diagnostics?.record(stage,{id:this.id,field:this.field,origin:this.op.meta.origin});}
 wait(){if(!this.state)this.trace('awaiting_save');return this;}
 end(stage){if(this.state||!TERMINAL.has(stage))return false;this.state=stage;this.trace(stage);return true;}
 derived(){this.trace('derived_failed');}
}
