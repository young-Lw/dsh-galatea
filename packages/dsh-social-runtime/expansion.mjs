import {modelSelection} from './model-route.mjs';
import crypto from'node:crypto';
import{backgroundBudget,foregroundBusy,failureKind,detailSchedule,retryAfter}from'./background-budget.mjs';
import{emotionOpportunity}from'./emotion-social.mjs';
import{EventMotives}from'./event-motives.mjs';
import{safePath,atomicJson}from'./store.mjs';
import{LifeDiary,LIFE_DETAIL_PROMPT,LIFE_SHORT_PROMPT,LIFE_LONG_PROMPT}from'./life-diary.mjs';
import{LIFE_AFFECT_PROTOCOL}from'./life-affect.mjs';
import{bindLifeAffect}from'./psyche.mjs';
import{CrossChat,RELAY_REVIEW_PROMPT}from'./cross-chat.mjs';
import{Lurking,lurkingPrompt}from'./lurking.mjs';
import{SocialSchedule}from'./social-schedule.mjs';
import{knownScopes,loadTargetSettings,targetPolicy,allowedScope}from'./expansion-settings.mjs';
import{dateKey,readJSON,HOUR,generateJSON,parseJSON}from'./expansion-common.mjs';
import{quiet}from'./proactive.mjs';
import {ForumReader} from './forum-reader.mjs';
import {QzoneOpportunity} from './qzone-opportunity.mjs';
export class SocialExpansion{
 constructor(rt,{now=Date.now,generate}={}){
  this.rt=rt;this.now=now;this.generate=generate;this.abort=new AbortController();this.running=false;this.closed=false;
  this.file=safePath(rt.cfg.root,'expansion-state.json');this.data=readJSON(this.file,{version:1,calls:[],usage:{},failures:{},ready:false});
  // A request cannot survive its process. Keep the persisted attempt and cooldown.
  delete this.data.detailInFlight;
  this.motives=new EventMotives(rt,{now});this.diary=new LifeDiary(rt.cfg.root,{seed:rt.life.data.seed,profile:rt.life.profile,now,controls:()=>rt.cfg.controls??{},results:rt.store?.results,onCompleted:e=>this.motives.lifeCompleted(e),interests:()=>rt.selfMemory?.activityWeights()??rt.psyche.data.interests});this.lurking=new Lurking(rt,{now});this.schedule=new SocialSchedule(rt.cfg.root,{seed:rt.life.data.seed,now});
  bindLifeAffect(this.diary,rt.psyche);
  this.motives.expansion=this;this.schedule.eventMotives=this.motives;this.schedule.onComplete=(slot,status)=>this.motives.finish(slot,status);if(rt.continuity)rt.continuity.eventSink=this.motives;
  this.cross=new CrossChat(rt,{now,review:(p,signal)=>this.run('relay',RELAY_REVIEW_PROMPT,p,signal)});
  this.qzoneOpportunity=new QzoneOpportunity(this);
  this.forumReader=new ForumReader(this);
 }
 save(){atomicJson(this.file,this.data);}
 ready(){const c=this.rt.bridge.opts.conn;return !this.closed&&!this.rt.closed&&!this.rt.bridge.stopped&&this.rt.bridge.opts.config?.enabled===true&&!this.rt.bridge.opts.config?.dryRun&&c?.connected===true&&String(c.selfId)===String(this.rt.cfg.botQQ);}
 lifeReady(){
  return !this.closed&&!this.rt.closed&&(this.ready()||this.wechatOnline?.()===true);
 }
 startClock(){
  if(this.timer||this.closed)return;
  const step=()=>{try{
   this.refresh?.();
   void this.tick().catch(()=>this.rt.status({expansionError:'BACKGROUND_TASK_FAILED'}));
  }catch{this.rt.status({expansionError:'BACKGROUND_TASK_FAILED'});}};
  this.timer=setInterval(step,30000);this.timer.unref?.();
  this.startup=setTimeout(step,1200);this.startup.unref?.();
 }
 budget(kind){return backgroundBudget(this.data,this.rt.cfg.controls,{kind,now:this.now(),closed:this.closed});}
 canRun(kind){this.data.calls=this.data.calls.filter(t=>this.now()-t<48*HOUR);return this.budget(kind).allowed;}
 async run(kind,system,payload,signal,images=[]){
  this.data.calls=this.data.calls.filter(t=>this.now()-t<48*HOUR);const budget=this.budget(kind);if(!budget.allowed)throw Object.assign(new Error('BACKGROUND_BUDGET_OR_BACKOFF'),{backgroundBudget:budget});
  const route=modelSelection(this.rt.bridge.opts,this.rt.cfg,true);
  if(!this.generate&&(!route||!this.rt.bridge.opts.ctx?.llm))throw new Error('BACKGROUND_MODEL_NOT_READY');
  const abort=AbortSignal.any([this.abort.signal,AbortSignal.timeout(60000),...(signal?[signal]:[])]);abort.throwIfAborted();this.data.calls.push(this.now());this.save();
  try{const result=await(this.generate?this.generate(kind,system,payload,abort,images):generateJSON(this.rt.bridge.opts.ctx,route,system,payload,abort,undefined,images));abort.throwIfAborted();
   const u=this.data.usage[kind]??={calls:0,inputTokens:0,outputTokens:0,cacheReadTokens:0};u.calls++;for(const key of['inputTokens','outputTokens','cacheReadTokens'])u[key]+=Number(result.usage?.[key])||0;delete this.data.failures[kind];if(this.data.failureKinds)delete this.data.failureKinds[kind];if(this.data.retryAfter)delete this.data.retryAfter[kind];this.save();return result;
  }catch(error){if(!this.closed){this.data.failures[kind]=this.now();(this.data.failureKinds??={})[kind]=failureKind(error);(this.data.retryAfter??={})[kind]=retryAfter(error,this.now());this.save();}throw error;}
 }
 async task(kind,system,payload,apply,metadata={}){
  if(!this.canRun(kind)||this.rt.active.size)return false;
  const diagnostic=['lurking','life-short'].includes(kind)?{id:crypto.randomUUID(),field:kind==='lurking'?'lurking_summary':'interest',origin:kind==='lurking'?'lurking':'life'}:null;let received=false;
  if(diagnostic)this.rt.learning?.record('eligible',diagnostic);
  try{const result=await this.run(kind,system,payload,this.abort.signal);received=true;this.abort.signal.throwIfAborted();apply(result);}
  catch(error){
   if(!this.closed){
    const code=failureKind(error,received?'apply':'request');
    (this.data.failureKinds??={})[kind]=code;
    if(kind==='life-details'){
     const day=this.diary.currentDay();
     if(day?.key===metadata.dayKey&&day.generation===metadata.generation&&day.detailStatus!=='complete'){
      day.detailFailure=code;this.diary.save();
     }
    }
   }
   if(diagnostic&&!received)this.rt.learning?.record(error.backgroundBudget?'rejected_limit':'request_failed',diagnostic);if(!received&&['lurking','life-details','life-short','life-long'].includes(kind)&&this.rt.store?.results){const op=this.rt.store.results.begin(kind==='lurking'?payload.scope:'@life',{origin:kind==='lurking'?'lurking':'life',through:metadata.through??Math.max(0,...(payload.events??[]).map(e=>e.seq??0)),sourceAt:metadata.sourceAt??0});for(const field of(kind==='lurking'?['profile','group_interest','member_interest']: kind==='life-details'?['life_project']:kind==='life-short'?['life_short','life_project',...(payload.assessmentSources?.length?['life_assessment']:[])]:['life_long']))op.row(field,{proposed:false}).end(error.backgroundBudget?'rejected_limit':'request_failed');op.finish();}if(!this.closed){this.data.failures[kind]=this.now();this.save();}}
  return true;
 }
 async tick(){
  if(this.running||this.closed)return;
  const qq=this.ready();
  if(!qq)this.schedule.expireOffline();
  this.data.lifeReady=qq||this.wechatOnline?.()===true;
  if(!this.data.lifeReady){this.data.ready=false;if(this.diary.data.online&&this.now()-this.diary.data.online.at>120000)this.diary.offline();this.save();return;}
  this.running=true;
  try{const rt=this.rt,c=rt.cfg.controls??{},snap=rt.life.snapshot(this.now());this.data.ready=qq;
   if(c.expandedLifeEnabled){
    rt.life.diary=this.diary;if(this.diary.data.online?.at!==this.now())this.diary.pulse(snap,qq?undefined:'weixin');const p=this.diary.detailPayload({scheduled:true});
    if(p&&this.canRun('life-details')&&!foregroundBusy(rt)){
     p.day.detailAttempts=(p.day.detailAttempts??0)+1;
     p.day.lastDetailAttempt=this.now();
     // Commit the attempt before I/O. A crash consumes one slot, never the entire day.
     p.day.detailFailure='interrupted';
     this.diary.save();
     this.data.detailInFlight={key:p.day.key,at:p.day.lastDetailAttempt};
     this.save();
     try{if(await this.task('life-details',LIFE_DETAIL_PROMPT,{activities:p.activities,projects:p.projects,projectStates:p.projectStates,previousResults:this.diary.results.modelReceipt('@life'),lifecycleEnabled:p.lifecycleEnabled,short:p.short,long:p.long,interests:rt.selfMemory?.summaries(),experienceMemory:rt.continuity?.enabled('lifeExperienceEnabled')?rt.continuity.data.experiences.slice(-4):undefined},r=>{
       if(!this.lifeReady()||!rt.cfg.controls?.expandedLifeEnabled)throw Error('STALE_LIFE_DETAILS');
       this.diary.applyDetails(r,p);
      },{dayKey:p.day.key,generation:p.generation}))return;
     }finally{delete this.data.detailInFlight;this.save();}
    }
   }else rt.life.diary=null;
   const settings=qq?loadTargetSettings(rt.cfg.adminRoot):null,scopes=qq?knownScopes(rt.cfg.root,rt.cfg.ownerQQ).filter(k=>allowedScope(rt.bridge.opts.config,k)):[];
   const lifeRecap=async()=>{
    if(!c.expandedLifeEnabled||foregroundBusy(rt)||!(this.lifeReady?.()??this.ready()))return false;
    const short=this.diary.shortPayload();
    if(short?.events.length){
     const sources=short.assessmentSources?.map(({proof,...source})=>source)??[];
     const system=LIFE_SHORT_PROMPT+(sources.length?'\nassessmentSources仅供activityAssessments使用，summary仍按events整理。'+LIFE_AFFECT_PROTOCOL:'');
     if(await this.task('life-short',system,{days:short.window,existing:short.existing,events:short.events,projects:short.projects,projectStates:short.projectStates,previousResults:this.diary.results.modelReceipt('@life'),lifecycleEnabled:short.lifecycleEnabled,selfInterests:rt.selfMemory?.summaries(),experienceMemory:rt.continuity?.enabled('lifeExperienceEnabled')?rt.continuity.data.experiences.slice(-4):undefined,...(sources.length?{assessmentSources:sources}:{})},r=>{
      const saved=this.diary.applyShort(r,short);
      if(!saved?.saved)return;
      const fresh=short.events.filter(e=>!short.priorThrough||e.seq>short.priorThrough);
      const value=parseJSON(r);
      rt.selfMemory?.recordLife(value.interestSignals,fresh);
      rt.continuity?.applyExperiences(value.experiences,fresh);
     }))return true;
    }
    const long=this.diary.longPayload();
    return Boolean(long&&await this.task('life-long',LIFE_LONG_PROMPT,{existing:long.existing,events:long.events,projectStates:long.projectStates,previousResults:this.diary.results.modelReceipt('@life')},r=>this.diary.applyLong(r,long)));
   };
   // No QQ scopes, outbound messages, image review, relay or proactive slots here.
   if(!qq){
    if(!await lifeRecap()&&!foregroundBusy(rt)&&this.lifeReady()){
     if(rt.roleOnly&&c.expandedLifeEnabled&&rt.video?.canWatch())await rt.video.tick();
     if(c.forumReadingEnabled===true)await this.forumReader.tick();
    }
    return;
   }
   const lurk=async()=>{if(!c.lurkingEnabled||!this.canRun('lurking')||rt.active.size)return false;for(const key of scopes.filter(k=>k.startsWith('group:')).sort((a,b)=>(this.lurking.data.groups[a]?.lastBatchAt??0)-(this.lurking.data.groups[b]?.lastBatchAt??0))){const p=targetPolicy(settings,key,rt.cfg.ownerQQ),minutes=p.lurkingMinutes??c.lurkingMinutes??120,task=await this.lurking.prepare(key,minutes,this.abort.signal);if(task)return this.task('lurking',lurkingPrompt(c,{culture:task.culture,agreements:Boolean(task.payload.existing.agreements?.length)}),task.payload,r=>{this.lurking.apply(r,task,minutes);task.g.lastBatchAt=this.now();this.lurking.save();},{through:task.page.through,sourceAt:Math.max(0,...task.page.records.map(e=>e.receivedAt??e.at??0))});}return false;};
   const first=this.data.lastKind==='life-recap'?lurk:lifeRecap,second=first===lurk?lifeRecap:lurk;
   // Due opportunities precede paid recaps so a slow recap cannot expire every slot.
   if(c.timedProactiveEnabled&&c.proactiveEnabled)for(const key of scopes){
    const p=targetPolicy(settings,key,rt.cfg.ownerQQ);if(!p.proactive||!p.mean)continue;
    const event=this.motives.candidates(key)[0],origin=event?'event':'scheduled';
    const slot=this.claimProactive(key,origin,{early:Boolean(event&&!event.ordinary),policy:p,event});
    if(!slot)continue;
    if(event&&!this.motives.claim(slot,key)){this.schedule.complete(slot,'event-no-longer-valid');continue;}
    const qq=key.startsWith('private:')?key.slice(8):null;if(qq&&!await this.cross.isFriend(qq)){this.schedule.complete(slot,'not-friend');continue;}
    try{
     if(!event){
      const outcome=await this.qzoneOpportunity.consider(key,slot);
      if(outcome){this.schedule.complete(slot,outcome);return;}
     }
     const chat=await rt.bridge.ensureChat({key,kind:key.split(':')[0],id:key.split(':')[1]});const reason=this.proactiveGate(key,{slot});if(reason||!this.schedule.isClaimed(slot)){this.schedule.complete(slot,reason??'opportunity-closed');continue;}
     chat.socialScheduledSlot=slot;rt.bridge.pendingProactive.add(key);
     const accepted=rt.dispatch(chat,`[自然主动交流候选；可以沉默] 随机提示：${slot.description}。它只是参考，不需要照题造句；由本轮主动决定协议选择真实起因和是否开口。群里接旧话须绑定原消息，讲自己的小事要有此刻提起它的缘由，没有就__SKIP__。${slot.motive==='verified-news'?'如确有相关想法，实际搜索/读取公开资料后再分享，不假装上网。':''}\n[自己的生活] ${rt.life.compact()}\n[本群兴趣] ${this.lurking.compact(key)}`);
     if(accepted===false){rt.bridge.pendingProactive.delete(key);chat.socialScheduledSlot=null;this.schedule.complete(slot,'dispatch-failed');}
    }catch{this.schedule.complete(slot,'dispatch-failed');}return;
   }
   if(this.now()-(this.data.lastMemeTaskAt??0)>=120000&&await rt.memeLibrary?.tick()){this.data.lastMemeTaskAt=this.now();return;}
   if(await first()){this.data.lastKind=first===lurk?'lurking':'life-recap';return;}
   if(await second()){this.data.lastKind=second===lurk?'lurking':'life-recap';return;}
   if(c.forumReadingEnabled===true)await this.forumReader.tick();

  }finally{this.running=false;if(!this.closed){this.data.lastTickAt=this.now();this.save();this.rt.status({expansion:{ready:this.data.ready,usage:this.data.usage,callsToday:this.data.calls.filter(t=>dateKey(t)===dateKey(this.now())).length,failures:Object.keys(this.data.failures),lifeDetails:detailSchedule(this.diary.currentDay(),this.now()).state,eventWriteOK:this.motives.writeOK,eventBlocked:this.motives.blocked}});}}
 }
 noteInteraction(key,qq){this.schedule.interact(key,qq);}
 proactiveGate(key,{slot,origin=slot?.origin,pending,policy}={}){
  const rt=this.rt,c=rt.cfg.controls??{},config=rt.bridge.opts.config,now=this.now();
  if(!this.ready()||c.proactiveEnabled!==true||config.proactiveEnabled===false)return'disabled-or-offline';
  if(origin!=='chatter'&&c.timedProactiveEnabled!==true)return'timed-disabled';
  const p=policy??targetPolicy(loadTargetSettings(rt.cfg.adminRoot),key,rt.cfg.ownerQQ);
  if(!p.proactive||!p.mean||!allowedScope(config,key))return'target-disabled';
  const current=rt.life.snapshot(now),events=rt.life.routine(dateKey(now,current.zone),current.zone);
  return this.schedule.gate(key,{slot,busy:current.activity==='睡觉'||events.some(e=>e.busy&&e.start<=now&&now<e.end),
   muted:quiet(c.quietHours??config.proactiveQuietHours??'00:00-08:00',now)||(rt.bridge.mutedUntil?.get(key)??0)>now,
   active:[...rt.active.values()].some(turn=>turn!==pending)||[...rt.jobs.values()].some(q=>q.some(job=>!job.proactive))||rt.waitingTurns.size>0,
   qq:key.startsWith('private:')?key.slice(8):null,cooldown:c.proactiveCooldown,hourlyCap:c.proactiveMax});
 }
 claimProactive(key,origin,{early=false,maxAdvanceMs,policy,focusId,event}={}){
  const rt=this.rt,p=policy??targetPolicy(loadTargetSettings(rt.cfg.adminRoot),key,rt.cfg.ownerQQ);
  if(!p.proactive||!p.mean||!this.ready()||rt.cfg.controls?.proactiveEnabled!==true||!allowedScope(rt.bridge.opts.config,key))return false;
  const snap=rt.life.snapshot(this.now()),events=rt.life.routine(dateKey(this.now(),snap.zone),snap.zone);
  const slot=this.schedule.available(key,p,events,{early,maxAdvanceMs});
  if(!slot)return false;
  const reason=this.proactiveGate(key,{origin,policy:p})??(rt.continuity?.allowOpportunity(key,slot.id)===false?'feedback-rest':
   !emotionOpportunity(rt,key,slot.id,{now:this.now()}).allow?'social-rest':null);
  if(this.schedule.claim(slot,reason,{origin,focusId}))return slot;
  if(event&&slot.status!=='pending')this.motives.cancelPending(event,slot.status);
  return false;
 }
 claimInterjection(key,{focus}={}){
  return this.claimProactive(key,'chatter',{early:true,maxAdvanceMs:focus?Infinity:1800000,focusId:focus?.memberId});
 }
 close(){clearInterval(this.timer);clearTimeout(this.startup);this.data.lifeReady=false;this.closed=true;this.abort.abort();this.qzoneOpportunity.close();this.schedule.expireOffline();if(!this.rt.roleOnly&&!this.wechatOnline?.())this.diary.offline();this.motives.close();this.data.ready=false;this.save();}
}
