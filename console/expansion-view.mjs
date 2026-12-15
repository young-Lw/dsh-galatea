import {backgroundBudget,detailSchedule,failureText} from '../packages/dsh-social-runtime/background-budget.mjs';
import {loadControls,CONTROL_DEFAULTS} from '../packages/dsh-social-runtime/controls.mjs';
import{safePath}from'../packages/dsh-social-runtime/store.mjs';
import{dateKey,readJSON}from'../packages/dsh-social-runtime/expansion-common.mjs';
import{knownScopes,loadTargetSettings,targetPolicy,saveTargetSettings}from'../packages/dsh-social-runtime/expansion-settings.mjs';
import{currentLifeDiaryDay}from'../packages/dsh-social-runtime/life-diary.mjs';
import{validateLifeProfile}from'../packages/dsh-social-runtime/life-profile.mjs';
import{MOTIVES,opportunityScheduleView}from'../packages/dsh-social-runtime/social-schedule.mjs';
import{lurkingGuardView}from'../packages/dsh-social-runtime/lurking-guard.mjs';
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>value&&Object.hasOwn(value,key)).map(key=>[key,value[key]]));
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const sourceReasons=new Set(['source-missing','source-invalid','source-retired','source-revoked','source-stale','track-unavailable']);
const report=p=>{try{const value=readJSON(p,{});return object(value)?value:{};}catch{return{};}};
const instant=value=>typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
const recent=(at,now)=>Number.isFinite(at)&&now>=at&&now-at<120000;
const origins=new Set(['scheduled','event','chatter']);
const motiveLabels=new Map(MOTIVES.map(([key,,label])=>[key,label]));
const focusCategories=['topic','relationship','curiosity','event'];
const opportunityStatuses=new Set([
 'practice-rest','practice-shared','voice-no-progress','voice-feedback-asked','voice-heard','topic-closed','voice-already-delivered',
 'pending','considering','success','skipped','offline','offline-expired','interrupted-no-retry','opportunity-expired','unknown-delivery',
 'feedback-rest','social-rest','conversation-busy','just-interacted','conversation-moved','quiet-or-muted','quiet-hours','busy-life',
 'disabled-or-offline','timed-disabled','target-disabled','global-cooldown','daily-cap','hourly-cap','model-budget','opportunity-in-progress',
 'schedule-unavailable','opportunity-closed','event-no-longer-valid','event-target-disabled','event-just-interacted',
 'no-grounded-opening','not-friend','dispatch-failed','reply-failed','chat-recovered','model-failed','model-skip','stale-draft',
 'missing-or-invalid-intent','invalid-intent-json','invalid-intent-schema','unknown-evidence','basis-without-evidence','unbound-reply',
 'event-basis-mismatch','event-stale','event-unbound-reply','greeting-not-due','already-shared','proactive-too-long','focus-changed','focus-already-used','focus-unbound-reply',
]);
const opportunityStatus=status=>opportunityStatuses.has(status)?status:'unreported';
function proactiveView(schedule,scope,day,now){
 const row=schedule.days?.[day+':'+scope],stats=opportunityScheduleView(schedule,{scope,now});
 const slots=(Array.isArray(row?.slots)?row.slots:[]).slice(0,32)
  .filter(slot=>Number.isFinite(slot?.at)&&dateKey(slot.at)===day).map(slot=>{
   const meta=slot.opportunity?.version===1?slot.opportunity:null;
   const checkedAt=slot.finishedAt??meta?.candidateAt;
   return{at:slot.at,status:opportunityStatus(slot.status),
    ...(Number.isFinite(checkedAt)&&checkedAt<=now&&dateKey(checkedAt)===day?{checkedAt}:{}),
    ...(origins.has(meta?.origin)?{origin:meta.origin}:{}),
    ...(motiveLabels.has(slot.motive)?{description:motiveLabels.get(slot.motive)}:{})};
  });
 const latest=stats.latest?{...stats.latest,status:opportunityStatus(stats.latest.status)}:null;
 return{...stats,latest,slots};
}
function currentFocus(runtime,scope,now,ready){
 const started=instant(runtime.startedAt),map=runtime.proactiveFocus;
 if(!ready||runtime.stoppedAt||!Number.isFinite(started)||started>now||!object(map)||!Object.hasOwn(map,scope))return null;
 const raw=map[scope],expiresAt=raw?.expiresAt;
 if(raw?.active!==true||!Number.isFinite(expiresAt)||expiresAt<=now||expiresAt>now+10*60000||!Array.isArray(raw.categories)||raw.categories.length>4)return null;
 const categories=focusCategories.filter(category=>raw.categories.includes(category));
 return categories.length?{categories,expiresAt}:null;
}
function projectSourceState(id,video,background,life,runtime,now){
 const pending=reason=>({status:'unverified',reason,canContinue:false,current:false}),at=instant(video.at),started=instant(runtime.startedAt);
 if(!recent(at,now)||!background.ready||!recent(instant(background.lastTickAt??life.online?.at),now)||runtime.stoppedAt||!Number.isFinite(started)||started>now||at<started)return pending('report-stale');
 const raw=object(video.projectSources)&&Object.hasOwn(video.projectSources,id)?video.projectSources[id]:null;
 if(!object(raw))return pending('source-unreported');
 if(!['live','retained','unavailable'].includes(raw.status)||typeof raw.canContinue!=='boolean'||raw.reason!==undefined&&raw.reason!==null&&!sourceReasons.has(raw.reason))return pending('report-invalid');
 const cross=raw.crossPart;
 if(cross!=null&&(!object(cross)||!Number.isSafeInteger(cross.part)||cross.part<2||cross.part>999||!Number.isSafeInteger(cross.cid)||cross.cid<=0||typeof cross.canConsider!=='boolean'||cross.requiresResume!==undefined&&typeof cross.requiresResume!=='boolean'||cross.requiresResume===true&&(cross.canConsider===true||raw.canContinue===true)||Object.keys(cross).some(k=>!['part','cid','canConsider','requiresResume'].includes(k))))return pending('report-invalid');
 const available=raw.status!=='unavailable'&&!sourceReasons.has(raw.reason);
 return{status:raw.status,...(sourceReasons.has(raw.reason)?{reason:raw.reason}:{}),canContinue:available&&raw.canContinue===true,current:true,...(cross?{crossPart:{part:cross.part,cid:cross.cid,canConsider:available&&cross.canConsider===true,...(cross.requiresResume!==undefined?{requiresResume:available&&cross.requiresResume===true}:{})}}:{})};
}
function projectView(p,sourceState){
 if(!object(p))return null;
 // The source capsule is private. Select display fields explicitly, including
 // nested structures; never spread the project or return receipts/bindings.
 const out=pick(p,['id','title','activity','type','topic','phase','revision','completedSessions','progress','nextGoal','updatedAt']);
 if(object(p.lastResult)){out.lastResult=pick(p.lastResult,['kind','text','at','adequacy']);if(object(p.lastResult.range))out.lastResult.range=pick(p.lastResult.range,['start','end']);}
 if(object(p.lifecycle))out.lifecycle={...pick(p.lifecycle,['action','reason','at','revision']),...(object(p.lifecycle.source)?{source:pick(p.lifecycle.source,['kind'])}:{})};
 if(object(p.videoProgress)){const v=p.videoProgress;out.videoProgress={...pick(v,['version','rangeCovered','continuousVision','workCompleted']),identity:pick(v.identity,['bvid','cid','part','duration']),ranges:(Array.isArray(v.ranges)?v.ranges:[]).slice(0,32).map(r=>pick(r,['start','end'])),next:object(v.next)?pick(v.next,['start','end']):null};}
 if(p.lastResult?.kind==='video-evidence'||object(p.videoProgress)||object(p.videoSource))out.videoSourceState=sourceState;
 return out;
}
function routineView(input){
 try{
  const {timeZone,food,sleep,meals}=validateLifeProfile(input);
  const clock=minute=>String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
  return {timeZone,food,wake:clock(sleep.wake),bed:clock(sleep.bed),meals:meals.map(({name,minute,duration})=>({name,time:clock(minute),duration}))};
 }catch{return null;}
}
function dayView(day){
 if(!day)return null;
 if(!Array.isArray(day.events))return day;
 return{...day,events:day.events.map(entry=>{
  if(!object(entry))return entry;
  const {affectSource,affectInterrupted,...event}=entry;
  return event;
 })};
}
export function expansionView(root,admin,ownerQQ,now=Date.now(),{lifeProfile}={}){
 const cfg=loadTargetSettings(admin),life=readJSON(safePath(root,'life-diary.json'),{}),lurking=readJSON(safePath(root,'lurking-state.json'),{groups:{}}),schedule=report(safePath(root,'social-schedule.json')),background=readJSON(safePath(root,'expansion-state.json'),{}),relay=readJSON(safePath(root,'relay-state.json'),{requests:[]}),day=dateKey(now);
 const video=report(safePath(admin,'video-status.json')),runtime=report(safePath(admin,'runtime-status.json')),projects=(Array.isArray(life.projects)?life.projects:[]).map(p=>projectView(p,projectSourceState(p?.id,video,background,life,runtime,now))).filter(Boolean);
 const routine=routineView(lifeProfile),lifeDay=dayView(currentLifeDiaryDay(life,now,routine?.timeZone)),ready=Boolean((background.lifeReady??background.ready)&&recent(instant(background.lastTickAt??life.online?.at),now));
 const controls=loadControls(admin)??CONTROL_DEFAULTS;
 const detail=detailSchedule(lifeDay,now);
 const budget=backgroundBudget(background,controls,{now,kind:'life-details'});
 if(controls.expandedLifeEnabled===false)detail.state='disabled';
 else if(lifeDay&&ready&&detail.state!=='complete'&&background.detailInFlight?.key===lifeDay.key&&background.detailInFlight?.at===lifeDay.lastDetailAttempt&&now-lifeDay.lastDetailAttempt<65000){
  detail.state='running';detail.reason=null;detail.retryAt=null;
 }else if(detail.state==='cooldown'||detail.state==='pending'){
  if(!ready)detail.state='offline';
  else if(!budget.allowed&&budget.retryAt>=(detail.retryAt??0)){
   detail.state=budget.reason==='backoff'?'cooldown':'budget';
   detail.retryAt=budget.retryAt;
  }
 }
 const recap=['life-short','life-long'].filter(k=>background.failures?.[k]).map(k=>({
  kind:k,at:background.failures[k],reason:failureText(background.failureKinds?.[k]??'legacy')
 }));
 return{ready,callsToday:(background.calls??[]).filter(t=>dateKey(t)===day).length,usage:background.usage??{},failures:Object.keys(background.failures??{}),
  life:{day:lifeDay,detail,recap,routine,activeDays:life.activeDays?.length??0,projects,short:life.short?.text??'',long:life.long?.text??'',shortCovered:life.short?.covered??0,shortPending:life.short?.build?.covered??0,shortUpdatedAt:life.short?.updatedAt,longUpdatedAt:life.long?.updatedAt},
  targets:knownScopes(root,ownerQQ).map(scope=>{const g=lurking.groups[scope];return{scope,owner:scope==='private:'+ownerQQ,policy:targetPolicy(cfg,scope,ownerQQ),lurking:g?{nextAt:g.nextAt,lastAt:g.lastAt,lastRows:g.lastRows??0,coveredThrough:g.through,rows:g.rows??0,status:g.error??(g.end?'processing':'waiting'),retry:scope.startsWith('group:')?lurkingGuardView(root,admin,scope,now):null,topics:g.topics,people:g.people,lastSummary:g.lastSummary??'',windows:g.windows?.slice(-3)??[]}:null,proactive:{...proactiveView(schedule,scope,day,now),focus:currentFocus(runtime,scope,now,ready)}};}).sort((a,b)=>Number(b.owner)-Number(a.owner)||a.scope.localeCompare(b.scope)),
  relays:relay.requests.slice(-10).reverse().map(({at,from,target,status})=>({at,from,target,status}))};
}
export function updateTarget(root,admin,ownerQQ,input){return saveTargetSettings(admin,root,ownerQQ,input);}
