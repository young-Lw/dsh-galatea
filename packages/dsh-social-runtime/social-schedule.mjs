import{safePath,atomicJson}from'./store.mjs';import{dateKey,instant,roll,weighted,digest,readJSON,HOUR}from'./expansion-common.mjs';
export const MOTIVES=[['share-now',5,'分享正在做的小事'],['finished',4,'分享完成一件事的感受'],['small-setback',2,'轻松吐槽一个小挫折'],['ask-expert',2,'向同好请教'],['continue-topic',5,'接续以前没聊完的话题'],['keep-promise',2,'想起共同小约定，有依据才提'],['shared-memory',3,'想起共同经历'],['interest-progress',5,'聊作品或兴趣进度'],['discovery',3,'发现有趣的东西'],['verified-news',3,'实际联网了解对方感兴趣的公开资讯'],['curiosity',3,'对熟悉话题有一个小问题'],['add-information',2,'给旧问题补充新发现'],['light-joke',3,'一个适合当前关系的轻松梗'],['meme',2,'有触发点时分享表情'],['season',1,'季节或节日的小感受'],['hello-again',2,'很久没聊的轻问候，不催人'],['new-interest',2,'尝试一个新爱好'],['anticipation',3,'期待自己的下一件小事'],['celebrate',2,'庆祝对方公开分享的成果'],['music',2,'聊喜欢的音乐或作品']];
export function sampleOpportunities(seed,key,day,policy,dayEvents=[],now=0){
 const k=day+':'+key,mean=policy.mean/(policy.unit==='week'?7:1),eligible=[];
 for(let i=0;i<32;i++){const at=instant(day,480+i*30)+Math.floor(roll(seed,k+':time:'+i)*1800000);if(!dayEvents.some(e=>e.busy&&e.start<=at&&at<e.end))eligible.push({i,at});}
 const probability=Math.min(.25,mean/Math.max(1,eligible.length)),slots=[];
 for(const{i,at}of eligible)if(roll(seed,k+':pick:'+i)<probability){const group=key.startsWith('group:'),motive=weighted(seed,k+':motive:'+i,MOTIVES.map(m=>[m,m[1]*(group?['verified-news','light-joke','continue-topic','ask-expert'].includes(m[0])?1.5:1:['hello-again','share-now','interest-progress'].includes(m[0])?1.5:1)]));slots.push({id:digest(k+':'+i),scope:key,at,motive:motive[0],description:motive[2],status:at<now?'offline-expired':'pending'});}
 return{day,scope:key,mean:policy.mean,unit:policy.unit,probability,slots};
}
const SCOPE=/^(?:group|private):[1-9]\d{4,14}$/;
const ORIGINS=new Set(['scheduled','event','chatter','planner']);
const MAX_DELAY=120000, MAX_CLAIM_AGE=5*60000, MODEL_HOURLY_CAP=4;
const PENDING='pending', CONSIDERING='considering', UNKNOWN='unknown-delivery';
const STATUS=/^[a-z][a-z0-9-]{0,39}$/;
const FOCUS_ID=/^m[a-f0-9]{16}$/;
const isTerminal=status=>typeof status==='string'&&STATUS.test(status)&&status!==PENDING&&status!==CONSIDERING;
const evidence=slot=>slot?.opportunity?.version===1?slot.opportunity:null;
const clockOpen=(now,day)=>now>=instant(day,480);

export function opportunityScheduleView(data,{scope,now=Date.now()}={}){
 const row=SCOPE.test(scope??'')&&Number.isFinite(now)?data?.days?.[dateKey(now)+':'+scope]:null,slots=row?.slots;
 const out={measured:false,partial:false,sampled:0,candidates:0,attempted:0,modelRequests:0,selected:0,confirmed:0,unknown:0,latest:null};
 if(!Array.isArray(slots))return out;
 out.measured=row.opportunitiesVersion===1||slots.slice(0,32).some(evidence);
 out.partial=out.measured&&row.opportunitiesVersion!==1;
 for(const slot of slots.slice(0,32)){
  if(!slot||!STATUS.test(slot.status??''))continue;
  out.sampled++;
  const meta=evidence(slot);
  const seen=at=>Number.isFinite(at)&&at>=0&&at<=now;
  if(seen(meta?.candidateAt))out.candidates++;
  if(seen(meta?.attemptedAt)){
   out.attempted++;
   if(Number.isSafeInteger(meta.modelRequests)&&meta.modelRequests>=0&&meta.modelRequests<=2)out.modelRequests+=meta.modelRequests;
  }
  if(seen(meta?.selectedAt))out.selected++;
  if(slot.status==='success')out.confirmed++;
  if(slot.status===UNKNOWN)out.unknown++;
  const at=slot.finishedAt??meta?.candidateAt;
  if(seen(at)&&(!out.latest||at>=out.latest.at)){
   out.latest={status:slot.status,origin:ORIGINS.has(meta?.origin)?meta.origin:null,at};
  }
 }
 return out;
}

export class SocialSchedule{
 constructor(root,{seed,now=Date.now}={}){
  this.now=now;
  this.file=safePath(root,'social-schedule.json');
  this.data=readJSON(this.file,{version:1,seed,days:{},attempts:[],sent:[],lastInteraction:{}});
  this.data.uncertain??=[];
  this.writeOK=true;
  this.expireOffline({restarting:true});
 }
 save(){try{atomicJson(this.file,this.data);this.writeOK=true;}catch(error){this.writeOK=false;throw error;}}
 interact(key,qq){const now=this.now();this.data.lastInteraction[key]=now;if(qq)this.data.lastInteraction['qq:'+qq]=now;this.data.lastInteraction=Object.fromEntries(Object.entries(this.data.lastInteraction).filter(([,t])=>now-t<48*HOUR));this.save();}
 ensure(key,policy,dayEvents=[]){const day=dateKey(this.now()),k=day+':'+key;if(this.data.days[k])return this.data.days[k];const row=sampleOpportunities(this.data.seed,key,day,policy,dayEvents,this.now());row.opportunitiesVersion=1;this.data.days[k]=row;for(const old of Object.keys(this.data.days))if(old.slice(0,10)<dateKey(this.now()-30*24*HOUR))delete this.data.days[old];this.save();return row;
 }
 ownsSlot(slot,day){
  if(!slot||!Number.isFinite(slot.at)||!SCOPE.test(slot.scope??''))return false;
  const localDay=dateKey(slot.at);
  return (!day||day===localDay)&&Boolean(this.data.days[localDay+':'+slot.scope]?.slots?.includes(slot));
 }
 isClaimed(slot){
  const now=this.now(),meta=evidence(slot);
  return this.writeOK&&slot?.status===CONSIDERING&&this.ownsSlot(slot,dateKey(now))&&
   Number.isFinite(meta?.attemptedAt)&&now>=meta.attemptedAt&&now-meta.attemptedAt<MAX_CLAIM_AGE;
 }
 available(key,policy,events,{early=false,maxAdvanceMs=Infinity}={}){
  const now=this.now(),day=dateKey(now);
  if(!this.writeOK||!clockOpen(now,day))return null;
  const row=this.ensure(key,policy,events);
  this.expireSlots(now,{scope:key});
  if(!this.writeOK)return null;
  const due=row.slots.find(slot=>slot.status===PENDING&&slot.at<=now);
  if(due)return due;
  return early?row.slots.find(slot=>slot.status===PENDING&&slot.at>now&&
   dateKey(slot.at)===day&&slot.at-now<=maxAdvanceMs)??null:null;
 }
 due(key,policy,events){return this.available(key,policy,events);}
 gate(key,{busy=false,muted=false,active=false,qq,cooldown=15,hourlyCap=2,slot}={}){
  const now=this.now();
  const ownSlot=slot?.scope===key?slot:null;
  if(!this.writeOK)return 'schedule-unavailable';
  if(busy)return 'busy-life';
  if(muted)return 'quiet-or-muted';
  if(active)return 'conversation-busy';
  if(now-Math.max(this.data.lastInteraction[key]??0,this.data.lastInteraction['qq:'+qq]??0)<120000)return 'just-interacted';
  if(this.otherClaim(ownSlot,now))return 'opportunity-in-progress';
  const charges=[...this.data.sent,...this.data.uncertain];
  if(charges.some(t=>now-t<cooldown*60000))return 'global-cooldown';
  if(charges.filter(t=>dateKey(t)===dateKey(now)).length>=24)return 'daily-cap';
  if(charges.filter(t=>now-t<HOUR).length>=hourlyCap)return 'hourly-cap';
  if(this.attemptsLastHour(now)>=MODEL_HOURLY_CAP&&!this.isClaimed(ownSlot))return 'model-budget';
  return null;
 }
 attemptsLastHour(now){return this.data.attempts.filter(t=>now-t<HOUR).length;}
 hasReservedRequest(slot){
  const meta=evidence(slot);
  return this.isClaimed(slot)&&meta.reservedRequests>meta.modelRequests;
 }
 otherClaim(slot,now){
  const prefix=dateKey(now)+':';
  return Object.entries(this.data.days).some(([key,row])=>key.startsWith(prefix)&&row.slots.some(candidate=>
   candidate!==slot&&this.isClaimed(candidate)));
 }
 persistSlot(slot,mutate){
  const previous={...slot},attempts=this.data.attempts;
  mutate();
  try{this.save();return true;}catch{
   for(const key of Object.keys(slot))delete slot[key];
   Object.assign(slot,previous);
   this.data.attempts=attempts;
   return false;
  }
 }
 focusAvailable(slot,focusId){
  if(focusId===undefined)return true;
  if(typeof focusId!=='string'||!FOCUS_ID.test(focusId)||!this.ownsSlot(slot))return false;
  return !this.data.days[dateKey(slot.at)+':'+slot.scope].slots.some(other=>other!==slot&&
   Array.isArray(evidence(other)?.focusIds)&&evidence(other).focusIds.includes(focusId));
 }
 claim(slot,reason,{origin='scheduled',focusId}={}){
  const now=this.now(),day=dateKey(now);
  if(!this.writeOK||slot?.status!==PENDING||!this.ownsSlot(slot,day)||!clockOpen(now,day)||
   now-slot.at>MAX_DELAY||!ORIGINS.has(origin)||slot.at>now&&(reason||origin==='scheduled'))return false;
  if(focusId!==undefined&&(typeof focusId!=='string'||!FOCUS_ID.test(focusId)))return false;
  reason??=!this.focusAvailable(slot,focusId)?'focus-already-used':
   this.otherClaim(slot,now)?'opportunity-in-progress':
   this.attemptsLastHour(now)>=MODEL_HOURLY_CAP?'model-budget':null;
  if(reason){
   if(slot.at<=now&&isTerminal(reason)&&reason!=='success'&&reason!==UNKNOWN)this.finish(slot,reason,now,origin);
   return false;
  }
  return this.persistSlot(slot,()=>{
   slot.status=CONSIDERING;
   slot.origin=origin;
   slot.decidedAt=now;
   slot.opportunity={version:1,origin,candidateAt:now,attemptedAt:now,reservedRequests:1,modelRequests:0,
    ...(focusId?{focusIds:[focusId]}:{})};
   this.recordAttempt(now);
  });
 }
 recordAttempt(now){this.data.attempts=[...this.data.attempts.filter(t=>now-t<24*HOUR),now];}
 reserveRecheck(slot,{focusId}={}){
  const now=this.now(),meta=evidence(slot);
  if(!this.isClaimed(slot)||meta.reservedRequests!==1||meta.modelRequests!==1||
   Number.isFinite(meta.selectedAt)||this.attemptsLastHour(now)>=MODEL_HOURLY_CAP||
   !this.focusAvailable(slot,focusId))return false;
  return this.persistSlot(slot,()=>{
   slot.opportunity={...meta,reservedRequests:2,
    ...(focusId?{focusIds:[...new Set([...(meta.focusIds??[]),focusId])]}:{})};
   this.recordAttempt(now);
  });
 }
 noteModelRequest(slot){
  if(!this.hasReservedRequest(slot))return false;
  const meta=evidence(slot);
  return this.persistSlot(slot,()=>{slot.opportunity={...meta,modelRequests:meta.modelRequests+1};});
 }
 noteSelection(slot){
  const meta=evidence(slot);
  if(!this.isClaimed(slot)||meta.modelRequests<1)return false;
  if(Number.isFinite(meta.selectedAt))return true;
  return this.persistSlot(slot,()=>{slot.opportunity={...meta,selectedAt:this.now()};});
 }
 noteWire(slot){
  const meta=evidence(slot);
  if(!this.isClaimed(slot)||!Number.isFinite(meta.selectedAt))return false;
  if(Number.isFinite(meta.wireAt))return true;
  return this.persistSlot(slot,()=>{slot.opportunity={...meta,wireAt:this.now()};});
 }
 markTerminal(slot,status,now,origin){
  const meta=evidence(slot);
  const wireAt=meta?.wireAt;
  if(Number.isFinite(wireAt)&&status!=='success')status=UNKNOWN;
  slot.status=status;
  slot.finishedAt=now;
  if(origin&&!meta)slot.opportunity={version:1,origin,candidateAt:now};
  if(status==='success'){
   this.data.sent.push(now);
   this.data.lastInteraction[slot.scope]=now;
  }else if(status===UNKNOWN){
   this.data.uncertain.push(Number.isFinite(wireAt)?wireAt:now);
  }
  this.data.sent=this.data.sent.filter(t=>now-t<48*HOUR);
  this.data.uncertain=this.data.uncertain.filter(t=>now-t<48*HOUR);
 }
 finish(slot,status,now,origin){
  this.markTerminal(slot,status,now,origin);
  // A final transport result in memory must never become eligible again if
  // disk is unavailable. An already durable claim remains terminal on restart.
  try{this.save();}catch{}
  this.onComplete?.(slot,slot.status);
  return this.writeOK;
 }
 complete(slot,status){
  if(!isTerminal(status)||!slot||![PENDING,CONSIDERING].includes(slot.status))return false;
  const meta=evidence(slot),owned=this.ownsSlot(slot);
  if(meta&&!owned||owned&&slot.status===PENDING&&['success',UNKNOWN].includes(status))return false;
  return this.finish(slot,status,this.now(),owned&&!meta?'scheduled':undefined);
 }
 expireSlots(now,{offline=false,restarting=false,scope}={}){
  const day=dateKey(now),finished=[];
  for(const [key,row]of Object.entries(this.data.days)){
   const expirePending=!scope||key===day+':'+scope;
   for(const slot of row.slots){
    if(expirePending&&slot.status===PENDING&&slot.at<=now&&(offline||now-slot.at>MAX_DELAY)){
     this.markTerminal(slot,'offline-expired',now);
     finished.push(slot);
    }else if(slot.status===CONSIDERING&&(offline||key.slice(0,10)!==day||
     now-(evidence(slot)?.attemptedAt??slot.decidedAt??slot.at)>=MAX_CLAIM_AGE)){
     this.markTerminal(slot,restarting?'interrupted-no-retry':offline?'offline':'opportunity-expired',now);
     finished.push(slot);
    }
   }
  }
  if(!finished.length)return 0;
  try{this.save();}catch{}
  for(const slot of finished)this.onComplete?.(slot,slot.status);
  return finished.length;
 }
 expireOffline({restarting=false}={}){return this.expireSlots(this.now(),{offline:true,restarting});}
 noteReactive(sent=false){if(sent)this.data.sent.push(this.now());else this.data.attempts.push(this.now());this.data.sent=this.data.sent.filter(t=>this.now()-t<48*HOUR);this.data.attempts=this.data.attempts.filter(t=>this.now()-t<24*HOUR);this.save();}
}
