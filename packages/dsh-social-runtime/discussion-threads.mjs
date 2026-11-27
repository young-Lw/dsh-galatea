import crypto from'node:crypto';
import{sourceReceipt,readTopicSource}from'./topic-sources.mjs';
import{directText,isForwarded}from'./inbound-content.mjs';
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v),fields=(v,keys)=>plain(v)&&Object.keys(v).every(k=>keys.includes(k));
const text=(v,n)=>typeof v==='string'&&!!v.trim()&&v.length<=n&&!/[<>\x00-\x1f]|密码|密钥|令牌|身份证|住址|病史|性取向|政治立场|https?:|sk-|\d{7,}/i.test(v);
const hash=v=>'p'+crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,12);
// Literal source parts are reading aids, not a semantic parser or new facts.
// Roles (before/after/condition) are still model suggestions and can be wrong.
function sourcePartsOf(value,quote){
 if(value===undefined)return undefined;
 const keys=['subject','before','after','condition','uncertainty'];
 if(!fields(value,keys)||!Object.keys(value).length||Object.keys(value).length>3||value.before!==undefined&&value.after===undefined)return null;
 if(!['after','condition','uncertainty'].some(k=>value[k]!==undefined))return null;
 if(Object.entries(value).some(([k,v])=>!text(v,k==='subject'?24:48)||!quote.includes(v))||Object.values(value).reduce((n,v)=>n+v.length,0)>80)return null;
 return Object.fromEntries(keys.filter(k=>value[k]!==undefined).map(k=>[k,value[k]]));
}
// Self-reported maintenance intent is diagnostic only. Actual submitted fields
// still traverse the original literal-source validator and confirmation path.
export function discussionPartsIntent(value){
 if(!plain(value)||!Object.hasOwn(value,'partsIntent'))return undefined;
 const declared=['omit','defer','submit'].includes(value.partsIntent)?value.partsIntent:'invalid',observed=value.sourceParts===undefined?'absent':'submitted';
 const status=declared==='invalid'?'invalid':observed==='submitted'?(declared==='submit'?'submitted':'conflict'):declared==='submit'?'missing':declared==='defer'?'deferred':'omitted';
 return{declared,observed,status};
}
export const DISCUSSION_STATE_PROTOCOL=`discussion是focus内可选字段，不额外输出维护块：{points:[{action:"add/qualify/retract",id:"限定/撤回的已有论点ID；add省略",who:"user/self",basis:"view/reported/hypothesis",quote:"本批本人逐字原话，最多120字",text:"仅self可填自己的推测，最多100字",dimension:"比较或讨论维度，最多24字",relation:"parallel/support/contrast，可省略",target:"关系指向的已展示论点ID，可省略"}]}。一次最多2项，不为普通闲聊填写。user只可view或reported，内容由程序保留quote原文；reported只是用户引用的资料说法，未独立核实。self只可hypothesis，不能写成用户事实。quote必须是本批真实直接发言，不用自己的回复/道歉、转发、他人原话冒充。
只限定或撤回对应who的已展示论点；用户只能改自己的论点，对别人的质疑用add+contrast，不能替别人撤回。qualify保留新旧并列及限定关系；retract只需action/id/who/quote，撤回目标不关闭整个话题。补充比较用add+relation:"parallel"和target，不自动取代旧比较；未决问题仍用focus.question，明确解决才清空或resolve。没有明确的新信息可省略，不能把角色认错当用户改口。已有discussion是带来源的讨论记录，优先于泛化摘要的观点归属；view/reported/hypothesis均不等于客观作品事实，不自动写成facts/people。add/qualify可另带sourceParts:{subject:主语,before:原状态,after:后状态,condition:条件或限定,uncertainty:未确定范围}，仅有必要时给至多3项、合计80字；subject最多24字，其余每项48字，全部逐字取自同一quote。before需同时有after，原文没说的不补；只有后状态时可只给after。需要说明片段维护意图时，point可带partsIntent:"omit/defer/submit"，分别是有意省略、有建议未提交、同次提交；submit须同时给完整sourceParts。未声明就未知，不把漏交当有意省略；它仅是自报意图，不证明已保存或建议有效，不为普通闲聊强填。sourceParts是单个对象，不是数组；缺少的主语或状态直接省略，不补近义改写。格式示例仅示形状，不能照抄成来源：{"action":"add","who":"user","basis":"view","quote":"笔记先手抄，后来改用表格。","sourceParts":{"subject":"笔记","before":"手抄","after":"改用表格"}}；实际quote和每个片段都改用本批可验证的逐字原文。它们只是有来源的片段定位，不证明模型分配的时序或因果正确，不能覆盖原句、归属及view/reported/hypothesis；摘要保留方向和限定。retract不填sourceParts。`;
export function proposeDiscussion(input,{prior,shown=[],actual,key,now=Date.now(),corrections}={}){
 if(input===undefined)return undefined;
 if(!fields(input,['points'])||!Array.isArray(input.points)||!input.points.length||input.points.length>2)return null;
 if(prior!==undefined&&(prior?.version!==1||!Array.isArray(prior.points)||prior.points.length>6))return null;
 const old=prior?.points??[],rows=structuredClone(old),ids=new Set(shown.map(x=>x.id));let changed=false;
 for(const v of input.points){
  if(!fields(v,['action','id','who','basis','quote','text','dimension','relation','target','sourceParts'])||!['add','qualify','retract'].includes(v.action)||!['user','self'].includes(v.who)||!text(v.quote,120))return null;
  const source=actual.find(s=>s.direction==='in'&&!isForwarded(s)&&directText(s).slice(0,450).includes(v.quote)),receipt=source&&sourceReceipt(key,source);
  if(!receipt||corrections?.unavailable||corrections?.applicable(key,[source.qq]).some(c=>(source.receivedAt??source.at??0)<=c.at))return null;
  const owner=v.who==='user'?source.qq:'self',target=old.find(p=>p.id===(v.id??v.target)),related=v.id??v.target;
  if(related&&(!ids.has(related)||!target))return null;
  if(v.action!=='add'&&(!v.id||target.owner!==owner||target.status!=='active')||v.action==='add'&&v.id)return null;
  if(v.action==='retract'){
   if(v.text!==undefined&&v.text!==''||v.dimension!==undefined&&v.dimension!==''&&!text(v.dimension,24)||v.target!==undefined||v.relation!==undefined||v.sourceParts!==undefined||v.basis!==undefined&&v.basis!==target.basis)return null;
   const row=rows.find(p=>p.id===target.id);row.status='retracted';row.withdrawal={quote:v.quote,receipt,at:now,correctionIds:corrections?.ids(key,[source.qq])??[]};changed=true;continue;
  }
  const basis=v.basis??(v.action==='qualify'?target.basis:undefined);
  if(!['view','reported','hypothesis'].includes(basis)||v.who==='self'&&basis!=='hypothesis'||v.who==='user'&&(basis==='hypothesis'||v.text!==undefined&&v.text!=='')||v.who==='self'&&!text(v.text,100)||v.dimension!==undefined&&!text(v.dimension,24))return null;
  if(v.relation!==undefined&&!['parallel','support','contrast'].includes(v.relation)||Boolean(v.target)!==Boolean(v.relation)||v.action==='qualify'&&(v.target||v.relation))return null;
  const sourceParts=sourcePartsOf(v.sourceParts,v.quote);if(sourceParts===null)return null;
  const id=hash([key,receipt.id,owner,v.quote,v.text??'',v.action,related??'']);if(rows.some(p=>p.id===id))continue;
  if(rows.filter(p=>p.status==='active').length>=4)return null;
  rows.push({id,owner,basis:basis,text:v.who==='user'?v.quote:v.text,quote:v.quote,dimension:v.dimension??'',status:'active',at:now,receipt,correctionIds:corrections?.ids(key,[source.qq])??[],...(sourceParts?{sourceParts}:{}),...(related?{relation:v.action==='qualify'?'limits':v.relation,target:related}:{})});changed=true;
 }
 if(!changed)return undefined;
 return{version:1,points:[...rows.filter(p=>p.status==='active'),...rows.filter(p=>p.status==='retracted').slice(-2)]};
}
// Diagnostics describe proposals only. The caller must separately confirm the
// send, source/version freshness, and authority write before reporting saved.
// Keep the strict legacy API above for callers that still need all-or-nothing.
function reviewSourceParts(value,quote){
 if(value===undefined)return{status:'not-proposed'};
 const accepted=sourcePartsOf(value,quote);if(accepted)return{status:'proposed',value:accepted};
 const keys=['subject','before','after','condition','uncertainty'];let reason='format';
 if(fields(value,keys)&&Object.keys(value).length&&Object.values(value).every(v=>typeof v==='string')){
  if(Object.keys(value).length>3||Object.entries(value).some(([k,v])=>v.length>(k==='subject'?24:48))||Object.values(value).reduce((n,v)=>n+v.length,0)>80)reason='limit';
  else if(!(value.before!==undefined&&value.after===undefined)&&['after','condition','uncertainty'].some(k=>value[k]!==undefined)&&Object.entries(value).every(([k,v])=>text(v,k==='subject'?24:48))&&Object.values(value).some(v=>!quote.includes(v)))reason='source';
 }
 return{status:'rejected',reason};
}
const partsOutcome=review=>({status:review.status,...(review.reason?{reason:review.reason}:{})});
export function proposeDiscussionDetailed(input,{prior,shown=[],actual=[],key,now=Date.now(),corrections}={}){
 if(input===undefined)return{state:undefined,status:'not-proposed',outcomes:[]};
 if(!fields(input,['points'])||!Array.isArray(input.points)||!input.points.length||input.points.length>2)return{state:null,status:'rejected',reason:'format',outcomes:[]};
 if(prior!==undefined&&(prior?.version!==1||!Array.isArray(prior.points)||prior.points.length>6))return{state:null,status:'rejected',reason:'prior',outcomes:[]};
 const old=prior?.points??[],rows=structuredClone(old),ids=new Set(shown.map(x=>x.id)),outcomes=[];let changed=false;
 for(const[index,v]of input.points.entries()){
  const intent=discussionPartsIntent(v),item={index,...(['add','qualify','retract'].includes(v?.action)?{action:v.action}:{}),...(intent?{partsIntent:intent}:{})},hasParts=plain(v)&&v.sourceParts!==undefined;
  const reject=reason=>outcomes.push({...item,core:{status:'rejected',reason},parts:hasParts?{status:'rejected',reason:'core-rejected'}:{status:'not-proposed'}});
  if(!fields(v,['action','id','who','basis','quote','text','dimension','relation','target','sourceParts','partsIntent'])||!['add','qualify','retract'].includes(v.action)||!['user','self'].includes(v.who)||!text(v.quote,120)){reject('format');continue;}
  const source=actual.find(s=>s.direction==='in'&&!isForwarded(s)&&directText(s).slice(0,450).includes(v.quote)),receipt=source&&sourceReceipt(key,source);
  if(!receipt){reject('source');continue;}
  if(corrections?.unavailable){reject('corrections-unavailable');continue;}
  if(corrections?.applicable(key,[source.qq]).some(c=>(source.receivedAt??source.at??0)<=c.at)){reject('corrected-source');continue;}
  const owner=v.who==='user'?source.qq:'self',target=old.find(p=>p.id===(v.id??v.target)),related=v.id??v.target;
  if(related&&(!ids.has(related)||!target)){reject('target');continue;}
  if(v.action!=='add'&&(!v.id||target.owner!==owner||target.status!=='active')||v.action==='add'&&v.id){reject('owner');continue;}
  if(v.action==='retract'){
   if(v.text!==undefined&&v.text!==''||v.dimension!==undefined&&v.dimension!==''&&!text(v.dimension,24)||v.target!==undefined||v.relation!==undefined||v.basis!==undefined&&v.basis!==target.basis){reject('format');continue;}
   const row=rows.find(p=>p.id===target.id),parts=hasParts?{status:'rejected',reason:'format'}:{status:'not-proposed'};
   if(row.status==='retracted'){outcomes.push({...item,id:row.id,core:{status:'unchanged',reason:'duplicate'},parts});continue;}
   row.status='retracted';row.withdrawal={quote:v.quote,receipt,at:now,correctionIds:corrections?.ids(key,[source.qq])??[]};changed=true;
   outcomes.push({...item,id:row.id,core:{status:'proposed'},parts});continue;
  }
  const basis=v.basis??(v.action==='qualify'?target.basis:undefined);
  if(!['view','reported','hypothesis'].includes(basis)||v.who==='self'&&basis!=='hypothesis'||v.who==='user'&&(basis==='hypothesis'||v.text!==undefined&&v.text!=='')||v.who==='self'&&!text(v.text,100)){reject('basis');continue;}
  if(v.dimension!==undefined&&!text(v.dimension,24)){reject('format');continue;}
  if(v.relation!==undefined&&!['parallel','support','contrast'].includes(v.relation)||Boolean(v.target)!==Boolean(v.relation)||v.action==='qualify'&&(v.target||v.relation)){reject('relation');continue;}
  const review=reviewSourceParts(v.sourceParts,v.quote),id=hash([key,receipt.id,owner,v.quote,v.text??'',v.action,related??'']),existing=rows.find(p=>p.id===id);
  if(existing){
   const parts=review.status==='proposed'?(JSON.stringify(sourcePartsOf(existing.sourceParts,existing.quote))===JSON.stringify(review.value)?{status:'unchanged',reason:'duplicate'}:{status:'rejected',reason:'duplicate-core'}):partsOutcome(review);
   outcomes.push({...item,id,core:{status:'unchanged',reason:'duplicate'},parts});continue;
  }
  if(rows.filter(p=>p.status==='active').length>=4){reject('capacity');continue;}
  rows.push({id,owner,basis,text:v.who==='user'?v.quote:v.text,quote:v.quote,dimension:v.dimension??'',status:'active',at:now,receipt,correctionIds:corrections?.ids(key,[source.qq])??[],...(review.status==='proposed'?{sourceParts:review.value}:{}),...(related?{relation:v.action==='qualify'?'limits':v.relation,target:related}:{})});changed=true;
  outcomes.push({...item,id,core:{status:'proposed'},parts:partsOutcome(review)});
 }
 if(!changed){const rejected=outcomes.some(o=>o.core.status==='rejected');return{state:rejected?null:undefined,status:rejected?'rejected':'unchanged',outcomes};}
 return{state:{version:1,points:[...rows.filter(p=>p.status==='active'),...rows.filter(p=>p.status==='retracted').slice(-2)]},status:'proposed',outcomes};
}
export function discussionProjection(state,{root,key,corrections,cutoff=Infinity,limit=6}={}){
 if(state?.version!==1||!Array.isArray(state.points)||state.points.length>6||corrections?.unavailable)return[];
 const valid=state.points.filter(p=>{
  if(!plain(p)||!/^p[0-9a-f]{12}$/.test(p.id)||!text(p.quote,120)||!text(p.text,120)||p.dimension&&!text(p.dimension,24)||p.target&&(!/^p[0-9a-f]{12}$/.test(p.target)||!['parallel','support','contrast','limits'].includes(p.relation))||!['active','retracted'].includes(p.status)||!['view','reported','hypothesis'].includes(p.basis)||sourcePartsOf(p.sourceParts,p.quote)===null)return false;
  const s=readTopicSource(root,key,p.receipt,{cutoff});if(!s||s.direction!=='in'||!directText(s).includes(p.quote)||p.owner!=='self'&&p.owner!==s.qq||p.owner==='self'&&p.basis!=='hypothesis'||p.owner!=='self'&&(p.basis==='hypothesis'||p.text!==p.quote))return false;
  if(corrections&&!corrections.rowAllowed(key,{text:p.text,correctionIds:p.correctionIds},[s.qq]))return false;
  if(p.status==='retracted'){const w=p.withdrawal,e=w&&readTopicSource(root,key,w.receipt,{cutoff});if(!e||p.owner!=='self'&&e.qq!==p.owner||!directText(e).includes(w.quote)||corrections&&!corrections.rowAllowed(key,{text:w.quote,correctionIds:w.correctionIds},[e.qq]))return false;}
  return true;
 });
 const selected=valid.slice(-limit),selectedIds=new Set(selected.map(p=>p.id));
 return selected.map(p=>({id:p.id,by:p.owner,basis:p.basis,s:p.text,...(p.dimension?{d:p.dimension}:{}),...(p.sourceParts?{sourceParts:sourcePartsOf(p.sourceParts,p.quote)}:{}),status:p.status,...(p.target?{rel:p.relation,...(selectedIds.has(p.target)?{to:p.target}:{priorUnavailable:true})}:{}),...(p.status==='retracted'?{withdrawal:p.withdrawal.quote}:{})}));
}
export function discussionFingerprint(continuity,key){return crypto.createHash('sha256').update(JSON.stringify(continuity?.view(key)?.topics?.map(t=>[t.id,t.revision,t.discussion??[]])??[])).digest('hex').slice(0,24);}
export function trimDiscussion(points,limit=2){
 const cap=Math.max(0,Math.min(6,Number.isInteger(limit)?limit:2));if(!cap)return[];
 const active=points.filter(p=>p.status==='active'),selected=[];
 const take=p=>{if(p&&selected.length<cap&&!selected.includes(p))selected.push(p);};
 if(active.length){
  // Current claims and their visible comparison/qualification target outrank
  // older withdrawals. Only choose among the already source/J-filtered rows.
  for(const p of [...active].reverse()){
   if(selected.length>=cap)break;take(p);
   let target=p.to&&points.find(x=>x.id===p.to);
   while(target&&selected.length<cap&&!selected.includes(target)){take(target);target=target.to&&points.find(x=>x.id===target.to);}
  }
  for(const p of [...points].reverse())if(p.status==='retracted')take(p);
 }else for(const p of points.slice(-cap))take(p);
 const rows=points.filter(p=>selected.includes(p)),ids=new Set(rows.map(p=>p.id)),omitted=Math.min(2,Math.max(points.filter(p=>p.status==='retracted'&&!ids.has(p.id)).length,...points.map(p=>Number.isInteger(p.retractedOmitted)?p.retractedOmitted:0),0));
 return rows.map((p,i)=>{const row={...p};delete row.retractedOmitted;if(p.to&&!ids.has(p.to)){delete row.to;row.priorUnavailable=true;}if(i===0&&omitted)row.retractedOmitted=omitted;return row;});
}
