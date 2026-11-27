// Source-bound motives. Captures facts at their existing commit points, never scans old history.
import fs from'node:fs';import crypto from'node:crypto';
import{safePath,atomicJson}from'./store.mjs';import{continuityOn,continuityConfig}from'./continuity-controls.mjs';import{sourceReceipt,readTopicSource}from'./topic-sources.mjs';
import{allowedScope,loadTargetSettings,targetPolicy}from'./expansion-settings.mjs';
import {OrdinaryMotives} from './ordinary-motives.mjs';
const HOUR=3600000,SCOPE=/^(private|group):[1-9]\d{4,14}$/,VIDEO=/视频|动画|电影|纪录片|看剧/;
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24);
const text=(v,n)=>typeof v==='string'?v.replace(/[<>\x00-\x1f]/g,' ').trim().slice(0,n):'';
const safe=s=>!/(?:密码|密钥|令牌|身份证|住址|病史|性取向|政治立场|sk-|\d{7,})/i.test(s);
const setting={life:'eventLifeEnabled',video:'eventVideoEnabled',concern:'eventConcernEnabled'};
const proofLife=e=>hash([e.id,e.activity,e.type,e.title,e.end,e.status]);
const proofVideo=j=>hash([j.id,j.metadata?.bvid,j.metadata?.cid,j.status,j.coverage?.adequacy,j.result?.summary]);
const proofConcern=c=>hash([c.id,c.qq,c.text,c.status,c.closedAt,c.closingEvidence]);
function validBinding(row){
 const b=row.ordinary;
 return !b||SCOPE.test(b.scope)&&b.id===row.id&&b.proof===row.proof&&Number.isInteger(b.revision)&&
  Boolean(sourceReceipt(b.scope,{...b.source,journalRef:b.source?.ref}));
}
function interrupt(row){
 if(row.ordinaryProactiveDelivery){row.status='spoken';row.outcome='ordinary-proactive-confirmed';}
 else{row.status='interrupted';if(row.ordinary)row.outcome='ordinary-restart';}
}
function load(file){try{if(fs.statSync(file).size>512*1024)return null;const d=JSON.parse(fs.readFileSync(file,'utf8'));return d.version===1&&Number.isFinite(d.startedAt)&&Array.isArray(d.rows)&&d.rows.length<=160&&d.rows.every(r=>r&&setting[r.kind]&&(r.scope==='self'||SCOPE.test(r.scope))&&typeof r.id==='string'&&typeof r.key==='string'&&Number.isFinite(r.at)&&Number.isFinite(r.expires)&&r.reference&&typeof r.reference.id==='string'&&typeof r.proof==='string'&&Array.isArray(r.receipts)&&r.receipts.length<=2&&typeof r.summary==='string'&&r.summary.length<=220&&Number.isInteger(r.revision)&&validBinding(r)&&['pending','considering','spoken','discussed','unused','cancelled','expired','interrupted'].includes(r.status))&&Array.isArray(d.seen)&&d.seen.length<=256&&d.seen.every(s=>s&&typeof s.key==='string'&&Number.isFinite(s.at))?d:null;}catch{return null;}}
export class EventMotives{
 constructor(rt,{now=Date.now}={}){
  this.rt=rt;this.now=now;this.file=safePath(rt.cfg.root,'social-events.json');const old=load(this.file);this.blocked=fs.existsSync(this.file)&&!old;this.writeOK=!this.blocked;
  this.data=old??{version:1,startedAt:now(),rows:[],seen:[]};
  this.ordinary=new OrdinaryMotives(this);
  if(old){let changed=false;for(const r of this.data.rows)if(r.status==='considering'||r.status==='pending'&&r.ordinary){interrupt(r);r.finishedAt=now();changed=true;}if(changed)this.save();}
 }
 enabled(kind){return !this.blocked&&this.writeOK&&continuityOn(this.rt.cfg.controls,'eventProactiveEnabled')&&(!kind||this.rt.cfg.controls?.[setting[kind]]!==false);}
 save(){if(this.blocked)return false;try{atomicJson(this.file,this.data);this.writeOK=true;return true;}catch{this.writeOK=false;return false;}}
 expiry(r){return Math.min(r.expires,r.at+continuityConfig(this.rt.cfg.controls).eventMaxAgeHours*HOUR);}
 prune(){const now=this.now();for(const r of this.data.rows)if(r.status==='pending'&&this.expiry(r)<=now){r.status='expired';r.finishedAt=now;}
  this.data.rows=[...this.data.rows.filter(r=>['pending','considering'].includes(r.status)).slice(-64),...this.data.rows.filter(r=>!['pending','considering'].includes(r.status)&&now-(r.finishedAt??r.at)<14*24*HOUR).slice(-96)];this.data.seen=this.data.seen.filter(s=>now-s.at<30*24*HOUR).slice(-256);
 }
 add({kind,origin,scope,at,summary,reference,proof,receipts=[],discussed=false}){
  if(!this.enabled(kind)||!setting[kind]||scope!=='self'&&!SCOPE.test(scope)||!Number.isFinite(at)||at<this.data.startedAt||at>this.now()+1000||!summary||!safe(summary))return null;
  const key=hash(origin);if(this.data.seen.some(s=>s.key===key))return null;this.prune();
  if(this.data.rows.filter(r=>['pending','considering'].includes(r.status)).length>=64)return null;
  const expires=at+continuityConfig(this.rt.cfg.controls).eventMaxAgeHours*HOUR;if(expires<=this.now())return null;
  const row={id:hash([key,at]),kind,key,scope,at,expires,summary:text(summary,220),reference,proof,receipts:receipts.slice(0,2),revision:1,status:discussed?'discussed':'pending',...(discussed?{finishedAt:this.now()}: {})};
  this.data.rows.push(row);this.data.seen.push({key,at:this.now()});this.prune();return this.save()?row:null;
 }
 lifeCompleted(e){
  if(e.status!=='completed'||e.end>this.now()||e.video||VIDEO.test(e.activity))return;
  return this.add({kind:'life',origin:'life:'+e.id,scope:'self',at:e.end,summary:'已结束一次虚构日常：'+[e.activity,e.type,e.title].filter(Boolean).join(' · ')+(e.goal?'；当时想做：'+e.goal+'，目标结果未确认':''),reference:{id:e.id},proof:proofLife(e)});
 }
 experienceAdded(e){const r=this.data.rows.find(r=>r.kind==='life'&&r.reference.id===e.event&&r.status==='pending');if(!r||!this.enabled('life')||!safe(e.detail+e.next))return;
  r.summary=text([e.activity,e.title,e.detail,e.next?'下次想法：'+e.next:''].filter(Boolean).join(' · '),220);r.revision++;this.save();
 }
 videoCompleted(job){
  if(job.status!=='done'||!job.autonomous||job.scope!=='self'||!job.metadata?.bvid||!job.result?.summary||!job.coverage||!(job.frameTimes?.length||job.coverage.transcriptSource&&job.coverage.transcriptSource!=='none'))return;
  return this.add({kind:'video',origin:'video:'+job.metadata.bvid+':'+(job.metadata.cid??job.metadata.part??1),scope:'self',at:job.finishedAt,summary:'实际读过《'+text(job.metadata.title,40)+'》片段；'+(job.coverage.adequacy==='partial'?'资料不完整；':'画面来自间隔取样；')+'限制：'+text((job.result.caveats??[]).join('；'),60)+'；发现：'+text(job.result.summary,100),reference:{id:job.id},proof:proofVideo(job)});
 }
 concernChanged(key,c,change,records,origin){
  if(change.status==='dropped'){for(const r of this.data.rows)if(r.kind==='concern'&&r.scope===key&&r.reference.id===c.id&&['pending','considering'].includes(r.status)){r.status='cancelled';r.finishedAt=this.now();}this.save();return;}
  if(change.status!=='resolved')return;
  let changed=false;for(const r of this.data.rows)if(r.kind==='concern'&&r.scope===key&&r.reference.id===c.id&&['pending','considering'].includes(r.status)){r.status=origin==='chat'?'discussed':'cancelled';r.finishedAt=this.now();changed=true;}if(changed)this.save();
  const sources=records.filter(e=>change.evidence.includes(e.id)&&e.qq===c.qq),receipts=sources.flatMap(e=>{const r=sourceReceipt(key,e);return r?[r]:[];});
  if(!receipts.length)return;
  return this.add({kind:'concern',origin:'concern:'+key+':'+c.id+':'+c.closedAt,scope:key,at:Math.max(...sources.map(e=>e.receivedAt??e.at)),summary:'朋友先前提过的事有了结果：'+text(c.text,85)+'；本人新进展：'+text(change.quote,100),reference:{id:c.id,qq:c.qq},proof:proofConcern(c),receipts,discussed:origin!=='lurking'});
 }
 valid(r,key,{claim=false}={}){
  if(!r||!this.enabled(r.kind)||r.scope!=='self'&&r.scope!==key||r.at>this.now()||this.expiry(r)<=this.now()||!['pending',...(claim?['considering']:[])].includes(r.status))return false;
  if(r.kind==='life'){const e=Object.values(this.expansion?.diary?.data.days??{}).flatMap(d=>d.events??[]).find(e=>e.id===r.reference.id);return Boolean(e&&e.status==='completed'&&e.end<=this.now()&&!VIDEO.test(e.activity)&&!e.video&&proofLife(e)===r.proof);}
  if(r.kind==='video'){const j=this.rt.video?.data.jobs.find(j=>j.id===r.reference.id);return Boolean(j&&j.status==='done'&&j.autonomous&&j.scope==='self'&&proofVideo(j)===r.proof);}
  const c=this.rt.continuity?.scope(key).concerns.find(c=>c.id===r.reference.id);return Boolean(c&&c.status==='resolved'&&proofConcern(c)===r.proof&&this.rt.continuity?.enabled('followupEnabled')&&this.rt.continuity.view(key,c.qq).habits.boundary!=='no_followup');
 }
 candidates(key){if(!this.enabled())return[];this.prune();let changed=false;
  for(const r of this.data.rows)if(r.status==='pending'&&(r.scope==='self'||r.scope===key)&&this.enabled(r.kind)&&!this.valid(r,key)){r.status='cancelled';r.outcome='source-changed';r.finishedAt=this.now();changed=true;}
  const eligible=[];
  for(const r of this.data.rows){
   if(this.ordinary.open.has(r.id)||!this.valid(r,key))continue;
   if(r.ordinary){
    if(r.ordinary.scope!==key)continue;
    const state=this.ordinary.context(r,r.ordinary);
    if(state==='closed'){r.status='cancelled';r.outcome='ordinary-context-ended';r.finishedAt=this.now();changed=true;}
    if(state!=='continued')continue;
   }
   eligible.push(r);
  }
  if(changed)this.save();return eligible.sort((a,b)=>b.at-a.at);
 }
 advanceOpportunity(key,row){const event=this.candidates(key)[0];if(!event||event.ordinary)return false;
  const slot=row.slots.find(s=>s.status==='pending'&&s.at>this.now()&&s.at-this.now()<30*60000&&!s.eventWake);if(!slot)return false;
  const floor=Math.floor(slot.at/1800000)*1800000,at=Math.max(this.now()+20000,floor);if(at>=slot.at)return false;
  slot.originalAt=slot.at;slot.at=at;slot.eventWake=event.id;return true;
 }
 claim(slot,key){if(!this.enabled())return null;const event=this.candidates(key)[0];if(!event)return null;
  event.status='considering';event.claim={slot:slot.id,scope:key,revision:event.revision,at:this.now()};slot.eventMotive={id:event.id,revision:event.revision,...(event.ordinary?{fromOrdinary:true}:{})};if(!this.save()){delete slot.eventMotive;return null;}return event;
 }
 cancelPending(row,status){
  if(!this.data.rows.includes(row)||row.status!=='pending')return;
  row.status='cancelled';row.outcome=text(status,40);row.finishedAt=this.now();this.save();
 }
 binding(slot,key){const ref=slot?.eventMotive;if(!ref)return null;const r=this.data.rows.find(e=>e.id===ref.id);
  if(!this.valid(r,key,{claim:true})||r.status!=='considering'||r.claim?.slot!==slot.id||r.claim.scope!==key||r.claim.revision!==ref.revision||r.revision!==ref.revision||
     r.ordinary&&(r.ordinary.scope!==key||this.ordinary.context(r,r.ordinary)!=='continued'))return null;
  const sources=r.scope==='self'?[]:r.receipts.flatMap(receipt=>{const e=readTopicSource(this.rt.cfg.root,key,receipt);return e?[e]:[];});if(r.kind==='concern'&&!sources.length)return null;
  return{row:r,sources,anchor:{id:'event:'+r.id,kind:'event',at:r.at,eventId:r.id,eventKind:r.kind,scope:r.scope,summary:r.summary,expires:r.expires,revision:r.revision}};
 }
 deliveryGate(context,key,slot){if(!context?.eventBinding)return null;const current=this.binding(slot,key);if(!current)return'event-no-longer-valid';
  const p=targetPolicy(loadTargetSettings(this.rt.cfg.adminRoot),key,this.rt.cfg.ownerQQ);if(!p.proactive||!p.mean||!allowedScope(this.rt.bridge.opts.config,key))return'event-target-disabled';
  if((this.expansion?.schedule.data.lastInteraction[key]??0)>current.row.claim.at)return'event-just-interacted';return null;
 }
 finish(slot,status){const id=slot?.eventMotive?.id;if(!id)return;const r=this.data.rows.find(e=>e.id===id);if(!r||r.status!=='considering'||r.claim?.slot!==slot.id)return;
  if(r.ordinary){
   if(r.ordinaryProactiveDelivery){this.ordinary.endRow(r,'spoken','ordinary-proactive-confirmed');return;}
   if(status==='unknown-delivery'){this.ordinary.endRow(r,'interrupted','ordinary-wire-unconfirmed');return;}
   if(status==='success'&&slot.intent?.eventId===id){
    this.ordinary.endRow(r,r.ordinaryProactiveAck?'unused':'interrupted',r.ordinaryProactiveAck?'ordinary-unverified':'ordinary-wire-unconfirmed');return;
   }
  }
  r.status=status==='success'?(slot.intent?.eventId===id?'spoken':'unused'):'cancelled';r.outcome=text(status,40);r.finishedAt=this.now();this.save();
 }
 acknowledge(key,intent){if(!intent?.send)return;let changed=false;for(const r of this.data.rows)if(r.status==='pending'&&!r.ordinary&&!this.ordinary.open.has(r.id)&&(r.scope==='self'||r.scope===key)&&((r.kind==='life'&&intent.evidence.includes('life:'+r.reference.id))||(r.kind==='concern'&&r.receipts.some(s=>intent.evidence.includes(s.id))))){r.status='discussed';r.finishedAt=this.now();changed=true;}if(changed)this.save();}
 suppressLife(e){return continuityOn(this.rt.cfg.controls,'eventProactiveEnabled')&&(Boolean(e.video)||VIDEO.test(e.activity)||this.data.seen.some(s=>s.key===hash('life:'+e.id))||e.status==='completed'&&!this.enabled());}
 close(){let changed=false;for(const r of this.data.rows)if(r.status==='considering'){interrupt(r);r.finishedAt=this.now();changed=true;}if(changed)this.save();}
}
export function eventMotivesView(root,{scope,details=false,controls={},now=Date.now()}={}){
 const file=safePath(root,'social-events.json'),d=load(file),rows=d?.rows??[],counts={pending:0,considering:0,spoken:0,discussed:0,unused:0,cancelled:0,expired:0,interrupted:0};
 const expiry=r=>Math.min(r.expires,r.at+continuityConfig(controls).eventMaxAgeHours*HOUR),status=r=>r.status==='pending'&&expiry(r)<=now?'expired':r.status;
 for(const r of rows){if(Object.hasOwn(counts,status(r)))counts[status(r)]++;}
 const labels={'ordinary-proactive-confirmed':'原主动机会已分享，平台已确认','ordinary-confirmed':'普通回复已提到，平台已确认','ordinary-wire-unconfirmed':'发送未获确认，停止续发','ordinary-unverified':'回复已送达，未确认讲到具体发现','ordinary-omitted':'本轮略过，等待相关接话','ordinary-context-ended':'会话依据已失效','ordinary-restart':'重启后已放下','ordinary-not-sent':'本轮没有发出','ordinary-cancelled':'普通回复已取消'};
 return{available:Boolean(d),damaged:fs.existsSync(file)&&!d,counts,recent:rows.slice(-12).reverse().map(r=>({kind:r.kind,at:r.at,status:status(r)})),...(details&&SCOPE.test(scope??'')?{details:rows.filter(r=>(r.scope==='self'||r.scope===scope)&&(!r.ordinary||r.ordinary.scope===scope)).slice(-8).reverse().map(r=>({kind:r.kind,at:r.at,status:status(r),summary:r.summary,expires:expiry(r),...(Object.hasOwn(labels,r.outcome)&&status(r)===r.status?{ordinaryOutcome:labels[r.outcome]}:{})}))}: {})};
}
