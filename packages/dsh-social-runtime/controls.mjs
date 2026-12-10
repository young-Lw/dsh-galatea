import{WEB_LIMITS}from'./web.mjs';
import{pickGlobalControls}from'./setting-scopes.mjs';
import fs from 'node:fs';import path from 'node:path';import{CONTINUITY_DEFAULTS,CONTINUITY_RANGES,CONTINUITY_INTEGERS,continuityConfig}from'./continuity-controls.mjs';
import {parseModelRoute} from './model-route.mjs';
export const CONTROL_DEFAULTS=Object.freeze({...CONTINUITY_DEFAULTS,...WEB_LIMITS,
 chatModelRoute:'',backgroundModelRoute:'',chatPerspectiveEnabled:false,cultureExpressionMode:'off',forumReadingEnabled:false,learnedExpressionsEnabled:false,mediaExpressionLearningEnabled:false,
 browserShareEnabled:false,browserShareScreenshotAllowed:false,learningDiagnosticsEnabled:true,curiosityStrength:.45,voiceEnabled:true,asrEnabled:true,musicRecognitionEnabled:false,remindersEnabled:true,plannerMentionChance:.1,voiceChance:.008,memeEnabled:true,memeChance:.32,memeGap:1,collectMemes:true,memeReviewEnabled:true,memeReviewDailyCalls:12,delayEnabled:true,inputQuietSeconds:0,incompleteWaitSeconds:2,proactiveEnabled:false,proactiveCooldown:15,proactiveMax:2,quietHours:'00:00-08:00',signatureEnabled:true,qzoneEnabled:true,ttsSpeed:1,cosySpeechSpeed:1,indexSpeechSpeed:1,cosySpeechStyle:"reference",indexSpeechStyle:"reference",autoRecover:true,expandedLifeEnabled:true,crossChatEnabled:true,relayEnabled:true,lurkingEnabled:true,lurkingMinutes:120,timedProactiveEnabled:true,backgroundDailyCalls:80,backgroundHourlyCalls:12,animeFrameLookupEnabled:false,videoEnabled:true,videoAutonomous:true,videoInterestSelection:true,videoResumeEnabled:true,videoCrossPartEnabled:true,videoExploreRatio:.25,videoAsr:true,videoTrigger:.8,videoDaily:8,videoAutoDaily:2,videoAutoMinutes:20,videoModelCalls:12,videoMaxMinutes:20,videoFrames:9,videoAdaptive:true,videoDetailLevel:'balanced',videoExtraRounds:2,videoFrameBudget:40});
const ranges={plannerMentionChance:[0,1],curiosityStrength:[0,1],...CONTINUITY_RANGES,webSearchPerTurn:[1,6],webFetchPerTurn:[1,10],webSearchHourly:[1,100],webFetchHourly:[1,150],memeReviewDailyCalls:[0,24],videoExploreRatio:[.15,.6],videoTrigger:[0,1],videoDaily:[1,24],videoAutoDaily:[0,6],videoAutoMinutes:[1,60],videoModelCalls:[1,30],videoMaxMinutes:[1,20],videoFrames:[9,27],videoExtraRounds:[0,2],videoFrameBudget:[9,40],voiceChance:[0,.08],memeChance:[0,.8],memeGap:[0,8],proactiveCooldown:[5,120],proactiveMax:[1,2],ttsSpeed:[.8,1.2],cosySpeechSpeed:[.8,1.2],indexSpeechSpeed:[.8,1.2],inputQuietSeconds:[0,2],incompleteWaitSeconds:[0,2],lurkingMinutes:[15,1440],backgroundDailyCalls:[1,200],backgroundHourlyCalls:[1,60]};
const cultureModes=['off','understand','respond','initiate'];
export function cultureExpressionMode(controls){
 if(controls && Object.hasOwn(controls,'cultureExpressionMode'))return cultureModes.includes(controls.cultureExpressionMode)?controls.cultureExpressionMode:'off';
 return controls?.cultureUnderstandingEnabled===true?'understand':'off';
}
export function validateControls(input,{partial=false}={}){
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('设置格式不正确');const next=partial?{}:{...CONTROL_DEFAULTS};
 for(const[k,v]of Object.entries(input)){
  if(k==='cultureUnderstandingEnabled'){
   if(typeof v!=='boolean')throw new Error('旧版用语理解开关必须为布尔值');
   if(!Object.hasOwn(input,'cultureExpressionMode'))next.cultureExpressionMode=cultureExpressionMode(input);
   continue;
  }
  if(!Object.hasOwn(CONTROL_DEFAULTS,k))throw new Error('存在不允许的设置项');
  if(ranges[k]){const[a,b]=ranges[k];if(typeof v!=='number'||!Number.isFinite(v)||v<a||v>b||([...CONTINUITY_INTEGERS,...Object.keys(WEB_LIMITS),'memeReviewDailyCalls','memeGap','proactiveCooldown','proactiveMax','lurkingMinutes','backgroundDailyCalls','backgroundHourlyCalls','videoDaily','videoAutoDaily','videoAutoMinutes','videoModelCalls','videoMaxMinutes','videoFrames','videoExtraRounds','videoFrameBudget'].includes(k)&&!Number.isInteger(v)))throw new Error('数值超出允许范围');if(k==='videoFrames'&&v%9!==0)throw new Error('概览帧数应为9、18或27');}
  else if(k==='chatModelRoute'||k==='backgroundModelRoute'){parseModelRoute(v);next[k]=v.trim();continue;}
  else if(k==='cultureExpressionMode'){if(!cultureModes.includes(v))throw new Error('请选择已有的圈内用语表达范围');}
  else if(k==='cosySpeechStyle'||k==='indexSpeechStyle'){if(!['reference','context','warm','neutral','happy','shy','soft','teasing'].includes(v))throw new Error('请选择已有的聊天语气');}
  else if(k==='videoDetailLevel'){if(!['economy','balanced','thorough'].includes(v))throw new Error('补看积极程度不正确');}
  else if(k==='quietHours'){if(typeof v!=='string'||v.length>80||!v.split(',').every(s=>/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(s.trim())))throw new Error('静默时段格式应为00:00-08:00');}
  else if(typeof v!=='boolean')throw new Error('开关必须为布尔值');next[k]=v;
 }return next;
}
export function loadControls(admin){const file=path.join(admin,'console-settings.json');return fs.existsSync(file)?validateControls(JSON.parse(fs.readFileSync(file,'utf8'))):null;}
export function applyControls(rt,value){
 const c=validateControls(value);rt.cfg.controls=c;Object.assign(rt.cfg.voice??={},{enabled:c.voiceEnabled});rt.cfg.voice.parameters??={};rt.cfg.voice.parameters.speed_factor=c.ttsSpeed;
 Object.assign(rt.cfg.asr??={},{enabled:c.asrEnabled});Object.assign(rt.cfg.replyTiming??={},{enabled:c.delayEnabled});Object.assign(rt.cfg.socialActions??={},{signature:c.signatureEnabled,qzone:c.qzoneEnabled});
 Object.assign(rt.cfg.conversation??={},{quietBaseMs:c.inputQuietSeconds*1000,modelWaitMs:c.incompleteWaitSeconds*1000});
 Object.assign(rt.bridge.opts.config,{memeEnabled:c.memeEnabled,imageCache:c.collectMemes?'all':'off',proactiveEnabled:c.proactiveEnabled,proactiveCooldownMinutes:c.proactiveCooldown,proactiveMaxPerHour:c.proactiveMax,proactiveQuietHours:c.quietHours});
 rt.voice.config=rt.cfg.voice;rt.voiceInbox.config=rt.cfg.asr;rt.actions.config=rt.cfg.socialActions;rt.video?.save?.();rt.browserShare?.reconfigure();rt.status({continuitySettings:continuityConfig(c),learningDiagnosticsEnabled:c.learningDiagnosticsEnabled,consoleSettingsAppliedAt:new Date().toISOString(),globalSettings:pickGlobalControls(c),backgroundSettings:{hourly:c.backgroundHourlyCalls,daily:c.backgroundDailyCalls},conversationSettings:{inputQuietSeconds:c.inputQuietSeconds,incompleteWaitSeconds:c.incompleteWaitSeconds},modelEffectsEnabled:rt.cfg.modelEffects?.enabled===true});
}
