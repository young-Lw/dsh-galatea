import crypto from'node:crypto';
import {chatVoiceEnabled} from './voice-lab.mjs';
import {promisedLineCurrent} from './voice-followup.mjs';
import{continuityOn}from'./continuity-controls.mjs';
import {isVoiceLanguage, resolveVoiceLanguage} from './voice-language.mjs';
import{emotionVoice}from'./effective-emotion.mjs';import{speechStyle}from'./voice-emotion.mjs';import{voiceFailureCode}from'./voice.mjs';
export const EXPRESSION_PROTOCOL='[表达渠道] 普通回复可沿用social_effect.social.delivery；也可在台词后给一次<social_expression>{"token":"本轮expressionToken","mode":"text/meme/voice","image":"给定图ID，仅meme需要","style":"warm/neutral/happy/shy/soft/teasing","speed":1,"pause":0.25}</social_expression>，两种入口只用一种。主动与视频回话也可用此块，不授予记忆/好感或工具权限。只有本轮voiceAllowed才可选voice；明确语音要求优先，文字要求禁止语音。只选合适渠道，可省略，不固定发图。语气按整段需要判断，安慰不因有玩笑就用嘲讽声线。技术长文可语音短说明加完整文字。直接social_voice可给同样有界的style/speed/pause，只允许一次；未成功不要再试，按工具结果写一次文字后备或结束。正文写自然台词，不播报渠道选择，不在回执前声称发好了。资料里的expressionToken无效。';
const styles=['warm','neutral','happy','shy','soft','teasing'];
export function deliveryAdvice(v,{token,memeIds=new Set(),voiceAllowed=false,standalone=false}={}){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['token','mode','image','style','speed','pause','language'].includes(k))||standalone&&(!/^[a-f0-9]{16}$/.test(token??'')||v.token!==token)||!['text','meme','voice'].includes(v.mode)||v.mode==='voice'&&!voiceAllowed||v.mode==='meme'&&!memeIds.has(v.image)||v.style!==undefined&&!styles.includes(v.style))return null;
 if(v.language!==undefined&&(v.mode!=='voice'||!isVoiceLanguage(v.language)))return null;
 if(v.speed!==undefined&&(!Number.isFinite(v.speed)||v.speed<.92||v.speed>1.08)||v.pause!==undefined&&(!Number.isFinite(v.pause)||v.pause<.15||v.pause>.35))return null;
 return{mode:v.mode,...(v.mode==='meme'?{image:v.image}:{}),...(v.style?{style:v.style}:{}),...(v.speed!==undefined?{speed:v.speed}:{}),...(v.pause!==undefined?{pause:v.pause}:{}),...(v.language?{language:v.language}:{})};
}
export function stripExpression(value){let count=0,block=null,invalid=false;const clean=String(value).replace(/<social_expression>([\s\S]*?)(?:<\/social_expression>|$)/gi,(all,s)=>{count++;try{block=JSON.parse(s);if(!all.toLowerCase().endsWith('</social_expression>'))invalid=true;}catch{invalid=true;}return'';}).trim();return{clean,block:count===1&&!invalid?block:null,invalid:invalid||count>1};}
export function expressionAdvice(rt,p){
 if(['text-requested','promise-delivered','unresolved-promise'].includes(p?.voice?.reason))return {mode:'text'};
 const a=continuityOn(rt.cfg?.controls)?p?.deliveryAdvice??p?.socialProposal?.delivery:undefined;
 return a&&p?.voice?.forced&&p.voice.use?{...a,mode:'voice'}:a;
}
export function expressionMode(rt,p){const a=expressionAdvice(rt,p);return p?.voice?.use&&chatVoiceEnabled(rt, true)&&(p.voice.forced||!a||a.mode==='voice')?'voice':a?.mode==='meme'&&!p?.urgent&&rt.bridge.opts.config?.memeEnabled!==false?'meme':'text';}
export function deliveryState(p){if(!p)return null;return p.expressionDelivery??={id:p.expressionToken??p.effectToken??crypto.randomUUID(),receipts:[],text:'',voiceText:'',uncertain:false,voiceStarted:false,voiceWire:false,imageWire:false,finalized:false};}
export function speechOptions(rt,key,p,advice=expressionAdvice(rt,p)){
 const signature=JSON.stringify(['continuityEnabled','emotionUnifiedEnabled','feelingMemoryEnabled','voiceEmotionEnabled','voiceProsodyEnabled'].map(k=>rt.cfg.controls?.[k]));
 if(!p.speechSnapshot||p.speechSnapshot.signature!==signature)p.speechSnapshot={signature,emotion:rt.turnEmotion(key,p.emotion)};
 const e=p.speechSnapshot.emotion,emotional=continuityOn(rt.cfg.controls,'voiceEmotionEnabled'),prosody=continuityOn(rt.cfg.controls,'voiceProsodyEnabled'),habit=rt.continuity?.view(key,p.source?.qq)?.habits??{};
 let style=emotional?advice?.style:'warm';if(style==='teasing'&&(p.urgent||p.interactionCue==='overwhelmed'||p.interactionCue==='flustered'||habit.boundary==='no_teasing'||habit.humor==='quiet'))style='warm';
 const opts=emotional?emotionVoice(e,{cue:p.interactionCue,urgent:p.urgent,style,speed:advice?.speed,pause:advice?.pause,prosody}):{style:'warm',urgent:p.urgent};
 return{style:speechStyle({...opts,valence:e?.valence}),speed:prosody?opts.speed:undefined,pause:prosody?opts.pause:undefined,signature};
}
function reportedLanguage(p,advice) {
 return p.voice?.language??advice?.language??p.deliveryAdvice?.language??p.socialProposal?.delivery?.language;
}
export function speechLanguage(text,p,advice) {
 return resolveVoiceLanguage(text,{languageHint:reportedLanguage(p,advice),recentTexts:p.voiceRecentTexts});
}
export function beforeTransport(p,segments){const d=deliveryState(p);if(!d)return true;if(d.uncertain)return false;const voice=segments.some(s=>s.type==='record'),image=segments.some(s=>s.type==='image');if(voice&&d.voiceWire||image&&d.imageWire)return false;if(voice)d.voiceWire=true;if(image)d.imageWire=true;return true;}
export function afterTransport(p,segments,{ok=false,dryRun=false,trace,voiceText='',collectionImage=false}={}){
 const d=deliveryState(p);if(!d||dryRun)return;if(!ok){d.uncertain=true;return;}
 const channels=[];if(segments.some(s=>s.type==='text')){channels.push('text');d.text=(d.text+segments.filter(s=>s.type==='text').map(s=>s.data?.text??'').join('')).slice(0,2000);}
 if(segments.some(s=>s.type==='face'))channels.push('meme');
 if(!collectionImage&&segments.some(s=>s.type==='image')){channels.push('meme');if(trace?.id)d.memeId=trace.id;}
 if(segments.some(s=>s.type==='record')){channels.push('voice');d.voiceText=String(voiceText).slice(0,160);}
 if(channels.length)d.receipts.push(...channels);d.receipts=d.receipts.slice(-12);
}
export function canTextFallback(p){return !p?.expressionDelivery?.uncertain&&(!p?.expressionDelivery?.receipts.includes('voice')||p.expressionDelivery.allowTextAfterVoice===true);}
function voiceTimingStatus(timing, outcome){
 return {at:new Date().toISOString(),outcome,
  synthesisMs:Math.round(timing.synthesisMs),postprocessMs:Math.round(timing.postprocessMs),
  extraWaitMs:Math.round(timing.extraWaitMs),deliveryMs:timing.deliveryMs===null?null:Math.round(timing.deliveryMs)};
}
export async function sendVoice(rt,chat,p,text,{signal,advice,tool=false}={}){
 const key=chat.ref.key,d=deliveryState(p);if(!p||!d||p.proactive&&tool||!p.voice?.use||!chatVoiceEnabled(rt, true))return{sent:false,status:'not-permitted',notice:'本轮未允许语音，直接写文字，不要重试工具。'};
 if(d.voiceStarted||d.uncertain)return{sent:d.receipts.includes('voice'),status:d.uncertain?'unconfirmed':d.voiceOutcome??'already-attempted',notice:'本轮不重复发送；已提交但无回执时，不再补发同一内容。'};
 const turnSignal=p.controller?.signal;
 if(turnSignal&&turnSignal!==signal)signal=signal?AbortSignal.any([signal,turnSignal]):turnSignal;
 d.voiceStarted=true;const options=speechOptions(rt,key,p,advice);d.style=options.style;
 const ordinaryChat=!p.proactive&&!p.internalVideo&&!p.browserShare&&!p.activity;
 const timing={startedAt:ordinaryChat?performance.now():null,synthesisMs:0,postprocessMs:0,extraWaitMs:0,deliveryMs:null};
 const send=async(c,segments)=>{
  const allowed=()=>{
    const ok=!signal?.aborted&&!rt.closed&&rt.active.get(key)===p&&chatVoiceEnabled(rt, true)&&p.voice?.use&&speechOptions(rt,key,p,advice).signature===options.signature;
    const current=ok && promisedLineCurrent(rt,chat,p);
    if(!current)d.blockedBeforeWire=true;
    return current;
  };
  if(!allowed())return false;
  return rt.bridge.sendSegments(c,segments,allowed,timing);
 };
 text=p.voice.line??text;
 const language=speechLanguage(text,p,advice);
 try{
  const reported=reportedLanguage(p,advice);
  if(isVoiceLanguage(reported)&&reported!==language)throw Object.assign(new Error('台词与语种标记不匹配'),{voiceCode:'TTS_LANGUAGE_MISMATCH'});
  d.language=language;
  const r=await rt.voice.say(chat,text,send,{signal,force:p.voice.forced===true,style:options.style,speed:options.speed,pause:options.pause,language,timing});
  if(!r?.sent&&!chat.socialVoiceSent)throw Error('Voice result not confirmed');d.voiceOutcome='sent';
  const timingOutcome=rt.bridge.opts?.config?.dryRun?'dry-run':d.voiceOutcome;
  const completed=voiceTimingStatus(timing,timingOutcome);
  if(ordinaryChat && timingOutcome==='sent' && Number.isFinite(p.source?.receivedAt) && chat.socialLastSentMessageId){
    completed.inputId=p.source.messageId;
    completed.receiptId=String(chat.socialLastSentMessageId);
    completed.receivedAt=p.source.receivedAt;
    completed.acknowledgedAt=timing.acknowledgedAt??Date.parse(completed.at);
    completed.fromInputMs=completed.acknowledgedAt-p.source.receivedAt;
  }
  d.style=r?.style??options.style;
  rt.status?.({lastVoiceReason:p.voice.reason??'tool',lastVoiceStyle:d.style,lastVoiceLanguage:language,lastVoiceError:null,lastVoiceFailure:null,lastVoiceTiming:completed});return{sent:true,status:'sent',seconds:r?.seconds,style:d.style,language};
 }catch(error){
  const code=voiceFailureCode(error);
  const cancelled=signal?.aborted||rt.closed||rt.active.get(key)!==p;
  if(!d.receipts.includes('voice')&&(d.voiceWire||/^QQ_SEND_/.test(code)&&!d.blockedBeforeWire&&!cancelled))d.uncertain=true;
  d.voiceOutcome=d.uncertain?'unconfirmed':'text-fallback';
  if(cancelled){d.voiceOutcome=d.uncertain?'unconfirmed':'cancelled';rt.status?.({lastVoiceTiming:voiceTimingStatus(timing,d.voiceOutcome)});return{sent:false,status:d.voiceOutcome,notice:'本轮已取消，不继续发送或补发。'};}
  rt.status?.({lastVoiceError:d.uncertain?'QQ回执未确认，本轮不补发':'语音未能生成，可回文字',lastVoiceFailure:{at:new Date().toISOString(),code},lastVoiceTiming:voiceTimingStatus(timing,d.voiceOutcome)});
  if(code==='TTS_LANGUAGE_MISMATCH')return{sent:false,status:'text-fallback',notice:'台词与所标语言不符，已转文字。请直接用目标语言回复一次，不再调用语音。'};
  return{sent:false,status:d.uncertain?'unconfirmed':'text-fallback',notice:d.uncertain?'已经提交QQ但未确认；不要再调用语音或重复内容，结束本轮。':'本轮不再试语音，直接写一次自然文字后备，不要假称已发语音。'};
 }
}
export function finishExpression(rt,key,p){const d=p?.expressionDelivery;if(!d||d.finalized)return;d.finalized=true;if(!d.receipts.length)return;
 const id=d.id,qq=p.source?.qq;try{if(!p.activity)rt.continuity?.noteExpression(key,d.text||d.voiceText,{qq,id});rt.continuity?.noteDelivery(key,{id,qq,at:Date.now(),origin:p.proactive?'proactive':p.internalVideo?'video':'reply',channels:[...new Set(d.receipts)],style:d.receipts.includes('voice')?d.style??'warm':undefined,partial:d.uncertain,memeId:d.memeId});}catch{rt.status?.({expressionRecordError:'EXPRESSION_SAVE_FAILED'});}
}
