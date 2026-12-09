import{attachLearningReceiptDetails}from'../packages/dsh-social-runtime/learning-results.mjs';
import{effectiveEmotion}from'../packages/dsh-social-runtime/effective-emotion.mjs';
import{lifeAffectView}from'../packages/dsh-social-runtime/life-affect.mjs';
import{isMealActivity,validateLifeProfile}from'../packages/dsh-social-runtime/life-profile.mjs';
import{continuityReadView,continuitySourcePreview}from'../packages/dsh-social-runtime/continuity-view.mjs';
import{ContextRenewals}from'../packages/dsh-social-runtime/context-renewal.mjs';
import{selfMemoryView}from'../packages/dsh-social-runtime/self-memory.mjs';
import {forumReadingView,saveForumReadingControl} from '../packages/dsh-social-runtime/forum-reading.mjs';
import{curiosityView,changeCuriosityPause}from'./curiosity-view.mjs';
import{groupCultureView,changeGroupCulture}from'./group-culture-view.mjs';
import { ReminderStore } from '../packages/dsh-social-runtime/reminder-store.mjs';
import { FeedWatchStore } from '../packages/dsh-social-runtime/feed-watch-store.mjs';
import {projectGuidePersona} from './companion-explanation.mjs';
import { readConnection } from '../packages/dsh-social-runtime/onebot-host.mjs';
import { resolveOneBotConfig } from '../packages/dsh-social-runtime/onebot-config.mjs';
import fs from'node:fs';import path from'node:path';import crypto from'node:crypto';import{paths,privateHost}from'./paths.mjs';
import{CONTROL_DEFAULTS,loadControls,validateControls}from'../packages/dsh-social-runtime/controls.mjs';import{atomicJson}from'../packages/dsh-social-runtime/store.mjs';import{imageType}from'../packages/dsh-social-runtime/memes.mjs';import{LifeState}from'../packages/dsh-social-runtime/life.mjs';
import{loadIdentity,validateIdentity}from'../packages/dsh-social-runtime/identity.mjs';import{moodSnapshot}from'../packages/dsh-social-runtime/psyche.mjs';import{people as readPeople,personDetail}from'./relations.mjs';
import{LifeDiary}from'../packages/dsh-social-runtime/life-diary.mjs';import{expansionView,updateTarget}from'./expansion-view.mjs';
import{requestLurkingRetry}from'./lurking-retry-view.mjs';
import{libraryView,libraryFile,libraryCommand}from'../packages/dsh-social-runtime/meme-library.mjs';
export function memeReview(){return libraryView(paths.root,paths.admin);}
export function reviewMeme(input){return libraryCommand(paths.root,paths.admin,input);}
import{globalSettingsView}from'./global-settings-view.mjs';
import{videoView,videoCommand}from'../packages/dsh-social-runtime/video.mjs';
export function globalSettings(){return globalSettingsView(paths.root,paths.admin);}
export function videos(){return videoView(paths.root,paths.admin);}
export function commandVideo(input){return videoCommand(paths.admin,input);}
export function forumReading(){return forumReadingView(paths.root);}
export function commandForumReading(input){return saveForumReadingControl(paths.root,input);}
export function curiosity(scope){return curiosityView(paths.root,paths.admin,{scope,controls:settings()});}
export function commandCuriosity(input){return changeCuriosityPause(paths.root,paths.admin,input,{controls:settings()});}
export function groupCulture(scope){return groupCultureView(paths.root,paths.admin,{scope,controls:settings(),botQQ:identity().botQQ});}
export function commandGroupCulture(input){return changeGroupCulture(paths.root,paths.admin,input,{controls:settings(),botQQ:identity().botQQ});}
const read=(p,fallback={})=>{try{return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));}catch{return fallback;}};
function continuityBoundary(){
 try{
  const renewals=new ContextRenewals(paths.root,paths.admin);
  return key=>renewals.boundary(key);
 }catch{
  return ()=>({seq:Number.MAX_SAFE_INTEGER});
 }
}
export function continuity(query={}){
 const r=read(path.join(paths.admin,'runtime-status.json')),c=settings();
 const episodeBoundary=query.details?continuityBoundary():undefined;
 const v=continuityReadView(paths.root,{...query,controls:c,runtimeControls:r.continuitySettings,appliedAt:r.consoleSettingsAppliedAt,episodeBoundary});
 v.diagnostics={...v.diagnostics,applied:r.learningDiagnosticsEnabled===c.learningDiagnosticsEnabled,writeOK:r.learningDiagnosticsWriteOK??null};
 v.eventMotives.writerWriteOK=r.expansion?.eventWriteOK??null;
 return{...attachLearningReceiptDetails(v,r.learningReceipts),reportedStartedAt:r.startedAt??null,reportedStoppedAt:r.stoppedAt??null};
}
export function memorySource({scope,id,kind,qq}){
 return continuitySourcePreview(paths.root,{scope,id,kind,qq,controls:settings(),
  boundary:continuityBoundary()(scope),botQQ:identity().botQQ});
}
export function settings(){return loadControls(paths.admin)??{...CONTROL_DEFAULTS};}
export function saveSettings(input){
 const changes=validateControls(input,{partial:true}),previous=settings(),next=validateControls({...previous,...changes});
 const file=path.join(paths.admin,'console-settings.json');
 if(previous.remindersEnabled===false && next.remindersEnabled===true){
  // DSH may have been offline throughout the disabled interval.
  const account=String(identity().botQQ);
  new ReminderStore(paths.root).discardDue(account,'disabled');
  new FeedWatchStore(paths.root).suspend(account);
 }
 if(fs.existsSync(file))fs.copyFileSync(file,file+'.previous');
 atomicJson(file,next);
 return next;
}
const deployment=()=>read(paths.deployment);
export function identity(){return loadIdentity(paths.admin,deployment());}
export function guidePersona(){
 const cfg=deployment();
 return projectGuidePersona(loadIdentity(paths.admin,cfg),cfg.consoleGuide??privateHost?.guidePresentation);
}
export function plannerAccess(identity) {
 try {
  const cfg=deployment(), connection=readConnection(paths.admin);
  if(String(cfg.botQQ)!==identity.botQQ || !connection.enabled)return null;
  const active=resolveOneBotConfig({...cfg.onebot,...connection,botQQ:identity.botQQ,
    adminUsers:cfg.onebot?.adminUsers??[identity.ownerQQ]});
  if(!active.enabled || active.dryRun)return null;
  const {dmPolicy,allowFrom,adminUsers,groupPolicy,groupAllowFrom}=active;
  return {dmPolicy,allowFrom,adminUsers,groupPolicy,groupAllowFrom};
 } catch {return null;}
}
export function saveIdentity(input){
 const current=identity();
 let update=input;
 if(input?.section==='aliases'||input?.section==='owner'){
  const {section,...fields}=input;
  const keys=section==='owner'?['ownerQQ']:['botAliases','ownerAliases'];
  if(Object.keys(fields).length!==keys.length||keys.some(k=>!Object.hasOwn(fields,k)))throw Error('请只提交本组身份设置');
  const {ownerQQ,botAliases,ownerAliases}=current;
  update={ownerQQ,botAliases,ownerAliases,...fields};
 }
 const next=validateIdentity(update,{botQQ:current.botQQ}),file=path.join(paths.admin,'social-identity.json');
 if(fs.existsSync(file))fs.copyFileSync(file,file+'.previous');
 atomicJson(file,next);
 return identity();
}
export function people(query=''){return readPeople(paths.root,identity(),query);}
export function person(qq){return personDetail(paths.root,identity(),qq,{controls:settings(),boundary:continuityBoundary()});}
export function expansion(){const cfg=deployment();return expansionView(paths.root,paths.admin,loadIdentity(paths.admin,cfg).ownerQQ,Date.now(),{lifeProfile:cfg.lifeProfile});}
export function saveTarget(input){return updateTarget(paths.root,paths.admin,identity().ownerQQ,input);}
export function retryLurking(input){return requestLurkingRetry(paths.root,paths.admin,input);}
export function lifeStatus(root,{lifeProfile,controls=CONTROL_DEFAULTS,now=Date.now(),runningSince}={}){
 const diaryPath=path.join(root,'life-diary.json');
 let life=null,diaryData,profile,mealMotionUntil=0;
 try{
  profile=validateLifeProfile(lifeProfile);
  if(fs.existsSync(path.join(root,'life-state.json'))){
   const clock=()=>now,state=new LifeState(root,{profile,now:clock,readOnly:true});
   if(controls.expandedLifeEnabled&&fs.existsSync(diaryPath))state.diary=new LifeDiary(root,{seed:state.data.seed,profile,now:clock,controls:()=>controls});
   const snapshot=state.snapshot(now);
   const date=new Date(now).toLocaleDateString('sv-SE',{timeZone:snapshot.zone});
   const detail=snapshot.meal?.food?'正在吃'+snapshot.meal.food+' · '+snapshot.meal.name:state.diary?.compact(snapshot);
   const events=state.routine(date,snapshot.zone);
   life={...snapshot,detail,schedule:events.map(e=>({
    activity:isMealActivity(e.activity)&&profile.food?'吃'+profile.food+' · '+e.activity:e.activity,
    detail:[e.type,e.title,e.goal].filter(Boolean).join(' · '),start:e.start,end:e.end,
    state:e.status==='completed'?'done':e.status==='missed'||e.status==='interrupted'?'missed':e.end<=now?'missed':e.start<=now?'active':'upcoming',
   }))};
   diaryData=state.diary?.data;
   const heartbeat=diaryData?.online?.at, meal=snapshot.meal;
   // A planned slot also appears in the life overview. Only a persisted active
   // event in the current online session can drive the character's visual.
   if(meal && Number.isFinite(runningSince) && Number.isFinite(heartbeat) &&
      runningSince<=heartbeat && meal.start<=heartbeat && heartbeat<=now && now<heartbeat+120000 &&
      events.some(e=>e.status==='active'&&e.activity===meal.name&&e.start===meal.start&&e.end===meal.end)){
    mealMotionUntil=Math.min(meal.end,heartbeat+120000,now+15000);
   }
  }
 }catch{}
 const mood=moodSnapshot(read(path.join(root,'psyche-state.json')),life,now,profile);
 const lifeAffect=controls.expandedLifeEnabled===false?undefined:lifeAffectView(diaryData??read(diaryPath),now);
 const effective=effectiveEmotion({mood,life:life??{},controls,now,lifeAffect});
 const {enabled,valence,feeling,levels,reasons}=effective;
 return {life,mealMotionUntil,emotion:{enabled,valence,feeling,...(levels?{levels}:{}),reasons:(reasons??[]).slice(0,2)}};
}
export function runtime(){
 const r=read(path.join(paths.admin,'runtime-status.json')),selfExpression=selfMemoryView(paths.root);
 const {life,emotion,mealMotionUntil}=lifeStatus(paths.root,{lifeProfile:deployment().lifeProfile,controls:settings(),runningSince:r.stoppedAt?undefined:Date.parse(r.startedAt)});
 emotion.interests=selfExpression.interests.slice(0,3).map(v=>({name:v.topic,weight:v.weight}));
 const {level,basis,used}=r.lastCultureExpression??{};
 const lastCultureExpression=['understand','respond','initiate'].includes(level)&&['local','forum','both'].includes(basis)&&
  typeof used==='boolean'&&!(level==='understand'&&used)?{level,basis,used}:null;
 return{selfExpression,lastCultureExpression,version:r.version??'—',startedAt:r.startedAt,stoppedAt:r.stoppedAt,turns:r.turns??0,media:r.media??{},usage:r.usage??{},voiceFailure:r.lastVoiceFailure??null,lastVoiceReason:r.lastVoiceReason??null,lastVoiceStyle:r.lastVoiceStyle??null,settingsAppliedAt:r.consoleSettingsAppliedAt??null,identityAppliedAt:r.identityAppliedAt??null,model:r.chatRoute??null,backgroundModel:r.backgroundRoute??null,roleCard:r.roleCard,waiting:r.waitingReplies??0,life,mealMotionUntil,mood:emotion.valence,emotion,proactive:r.proactive?{sent:r.proactive.sent,reason:r.proactive.lastReason}:null};
}
const galleryRoot=()=>path.join(paths.root,'media/memes');const id=name=>'c'+crypto.createHash('sha256').update(name).digest('hex').slice(0,20);
function manualGallery(){const dir=galleryRoot(),meta=read(path.join(dir,'catalog.json'));if(!fs.existsSync(dir))return[];
 return fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&!e.isSymbolicLink()&&/\.(png|jpe?g|gif|webp)$/i.test(e.name)).slice(0,300).flatMap(e=>{const file=path.join(dir,e.name),stat=fs.statSync(file);if(stat.size>8*1024*1024)return[];const fd=fs.openSync(file,'r'),b=Buffer.alloc(12);try{fs.readSync(fd,b,0,12,0);}finally{fs.closeSync(fd);}const ext=imageType(b);if(!ext)return[];const m=meta[e.name]??{};return[{id:id(e.name),name:e.name,caption:typeof m.caption==='string'?m.caption:path.parse(e.name).name,tags:Array.isArray(m.tags)?m.tags:[],enabled:m.enabled!==false,bytes:stat.size,type:ext}];});
}
export function gallery(){const review=memeReview();return[...manualGallery().map(i=>({...i,origin:"manual",status:"approved",statusLabel:"手动收藏",scopes:[],sends:review.manualAudits.filter(a=>a.id===i.id).slice(-8)})),...review.items];}
export function memeFile(key){if(/^a[a-f0-9]{64}$/.test(key))return libraryFile(paths.root,key);const e=gallery().find(e=>e.id===key);if(!e)throw new Error('没有这张表情');return path.join(galleryRoot(),e.name);}
export function editMeme(input){if(/^a[a-f0-9]{64}$/.test(input?.id))return reviewMeme({...input,action:'edit'});if(!input||Object.keys(input).some(k=>!['id','caption','tags','enabled'].includes(k)))throw new Error('无效的表情设置');const e=gallery().find(e=>e.id===input.id);if(!e)throw new Error('表情不存在');
 if(typeof input.caption!=='string'||!input.caption.trim()||input.caption.length>80||typeof input.enabled!=='boolean'||!Array.isArray(input.tags)||input.tags.length>10||input.tags.some(t=>typeof t!=='string'||t.length>20))throw new Error('描述或标签超出限制');
 const file=path.join(galleryRoot(),'catalog.json'),all=read(file);all[e.name]={caption:input.caption,tags:input.tags,enabled:input.enabled};atomicJson(file,all);return{saved:true};}
export function uploadMeme(input){if(!input||Object.keys(input).some(k=>!['name','base64'].includes(k))||typeof input.base64!=='string'||input.base64.length>11200000)throw new Error('上传格式或大小不正确');const b=Buffer.from(input.base64,'base64'),ext=imageType(b);if(!ext||b.length>8*1024*1024)throw new Error('只接受8MB以内的PNG/JPG/GIF/WebP');
 const name='upload-'+crypto.createHash('sha256').update(b).digest('hex').slice(0,24)+'.'+ext,file=path.join(galleryRoot(),name);fs.mkdirSync(galleryRoot(),{recursive:true});if(!fs.existsSync(file))fs.writeFileSync(file,b,{flag:'wx'});
 editMeme({id:id(name),caption:path.parse(String(input.name??'新表情')).name.slice(0,80)||'新表情',tags:[],enabled:true});return{saved:true};}
