import fs from'node:fs';import{safePath}from'../packages/dsh-social-runtime/store.mjs';import{CONTROL_DEFAULTS,loadControls}from'../packages/dsh-social-runtime/controls.mjs';import{backgroundBudget}from'../packages/dsh-social-runtime/background-budget.mjs';import{GLOBAL_SETTING_KEYS,SETTING_OWNERS,pickGlobalControls}from'../packages/dsh-social-runtime/setting-scopes.mjs';
const read=(file,fallback)=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')):fallback;
const shareOutcomes = new Set(['sent','unavailable','failed','revoked','unconfirmed','cancelled','busy','skipped']);

function browserShareReplyView(controls,runtime,now,field='webShareReply'){
 const reply=runtime[field];
 if(!controls.browserShareEnabled||runtime.stoppedAt||!shareOutcomes.has(reply?.status)||
    typeof reply.delivered!=='boolean'||!Number.isSafeInteger(reply.at)||reply.at<0||reply.at>now||
    now-reply.at>15*60_000)return null;
 if(reply.status==='sent'&&!reply.delivered)return null;
 const entry=['direct','number','companion'].includes(reply.entry)?reply.entry:null;
 const images=Number.isInteger(reply.images)&&reply.images>=0&&reply.images<=2?reply.images:null;
 const age=reply.latestImageAgeMs;
 const visualStatus=['attached','off','text_only','pending','stale','unavailable'].includes(reply.visualStatus)?reply.visualStatus:null;
 const failureStage=['prepare','image','model','reply','delivery','timeout','cancelled'].includes(reply.failureStage)?reply.failureStage:null;
 return {status:reply.status,delivered:reply.delivered,at:new Date(reply.at).toISOString(),
   ...(entry?{entry}:{}),...(images!==null?{images}:{}),...(visualStatus?{visualStatus}:{}),...(failureStage?{failureStage}:{}),...(images>0&&Number.isSafeInteger(age)&&age>=0&&age<=15*60_000?{latestImageAgeMs:age}:{})};
}

function browserShareView(controls, runtime, now) {
 const idle=status=>({status,count:0});
 if(!controls.browserShareEnabled)return idle('disabled');
 if(runtime.stoppedAt)return idle('offline');
 const share=runtime.webShare;
 if(['disabled','unpaired','ready','error'].includes(share?.status))return idle(share.status);
 if(share?.status!=='active'||!Number.isSafeInteger(share.count)||share.count<1||share.count>20)return idle('unknown');
 const value=share.expiresAt;
 const expiresAt=typeof value==='number'?value:typeof value==='string'&&value.length<=32?Date.parse(value):NaN;
 if(!Number.isSafeInteger(expiresAt)||expiresAt>now+15*60_000)return idle('unknown');
 if(expiresAt<=now)return idle('ready');
 const live=share.live,liveExpires=live?.expiresAt;
 const liveView=Number.isSafeInteger(liveExpires)&&liveExpires>now&&liveExpires<=expiresAt&&
   Number.isSafeInteger(live.revision)&&live.revision>0?{expiresAt:new Date(liveExpires).toISOString(),revision:live.revision,...(live.navigating===true?{navigating:true}:{})}:null;
 return {status:'active',count:share.count,expiresAt:new Date(expiresAt).toISOString(),...(liveView?{live:liveView}:{})};
}

export function globalSettingsView(root,admin,now=Date.now()){
 const c=loadControls(admin)??CONTROL_DEFAULTS,r=read(safePath(admin,'runtime-status.json'),{}),state=read(safePath(root,'expansion-state.json'),{}),controls=pickGlobalControls(c),reported=r.globalSettings;
 const usage=Object.fromEntries(Object.entries(state.usage??{}).map(([kind,u])=>[kind,Object.fromEntries(['calls','inputTokens','outputTokens','cacheReadTokens'].map(k=>[k,Number(u[k])||0]))]));
 return{controls,owners:SETTING_OWNERS,globalKeys:GLOBAL_SETTING_KEYS,applied:Boolean(reported)&&GLOBAL_SETTING_KEYS.every(k=>reported[k]===controls[k]),appliedAt:r.consoleSettingsAppliedAt,reportedStartedAt:r.startedAt,reportedStoppedAt:r.stoppedAt,budget:backgroundBudget(state,c,{now}),usage,webReading:Object.fromEntries(['content','partial','frame','empty','stale'].map(k=>[k,Number(r.web?.reading?.[k])||0])),webShare:browserShareView(c,r,now),webShareReply:browserShareReplyView(c,r,now),webShareCompanion:browserShareReplyView(c,r,now,'webShareCompanion'),compaction:r.compaction?Object.fromEntries(['capacity','threshold','retain','calls','failed','lastChars'].map(k=>[k,r.compaction[k]])):null};
}
