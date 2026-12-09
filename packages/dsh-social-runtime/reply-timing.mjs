import crypto from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';

// Count displayed text only. Quoted message IDs, markup and encoded media have no reading time.
export function outgoingDelay(segments, voiceText, first) {
  let characters=0;
  for(const segment of segments){
    const value=segment.type==='text'?segment.data?.text:segment.type==='record'?voiceText:'';
    if(typeof value!=='string')continue;
    for(const char of value){
      if(!/\s/u.test(char))characters++;
      if(characters>=120)break;
    }
    if(characters>=120)break;
  }
  return first?Math.min(8000,2000+50*characters):Math.min(3500,1800+25*characters);
}

// Serialize submissions in one turn, including text, voice and pictures from different senders.
// Measure subsequent spacing from the previous receipt so an existing transport wait counts.
export function createReplyPacer({now=()=>performance.now(),wait=(ms,signal)=>sleep(ms,undefined,{signal})}={}){
  const turns=new WeakMap();
  return function pace(turn, segments, voiceText, canSend, send, voiceTiming){
    let state=turns.get(turn);
    if(!state){state={tail:Promise.resolve(),confirmedAt:null};turns.set(turn,state);}
    const run=async()=>{
      if(!canSend())return false;
      const first=state.confirmedAt===null;
      const gap=outgoingDelay(segments,voiceText,first);
      // First chat voice can spend its existing delay preparing the same audio.
      // An earlier confirmed bubble always anchors the next gap instead.
      const anchor=first?voiceTiming?.startedAt:state.confirmedAt;
      const ms=anchor==null?gap:Math.max(0,gap-(now()-anchor));
      if(ms>0){
        const waitStarted=now();
        try{await wait(ms,turn.controller?.signal);}
        catch(error){if(turn.controller?.signal.aborted)return false;throw error;}
        finally{if(voiceTiming)voiceTiming.extraWaitMs=now()-waitStarted;}
      }
      if(!canSend())return false;
      const ok=await send();
      if(ok===true)state.confirmedAt=now();
      return ok;
    };
    const result=state.tail.then(run);
    state.tail=result.catch(()=>{});
    return result;
  };
}
const draw=(seed,key)=>crypto.createHmac('sha256',seed).update(key).digest().readUInt32BE()/4294967296;
export const urgent=text=>/急救|救命|(?:想|要|准备|打算|马上)(?:自杀|跳楼|割腕|伤害自己)|活不下去|不想活了|呼吸困难|大量出血|有人(?:要|正在)打我|着火了|紧急|立即停止|别再发了/.test(String(text));
export function emotionalCue(text){
  text=String(text);if(/歌词|台词|引用|比如|假如|他说|她说|开玩笑|喜欢你(?:的|这个|这点|这句话|这种)/.test(text))return '';
  if(/我(?:真的|好|很|特别|一直|非常|越来越){0,3}(?:爱你|喜欢你)|我想(?:和你在一起|娶你)|嫁给我|做我(?:女朋友|老婆)/.test(text))return 'flustered';
  if(/只有你(?:懂我|陪我)|我离不开你|你不能离开我|不许不理我|你必须一直陪我|我受够了|我现在(?:特别|非常|真的)?(?:愤怒|崩溃)/.test(text))return 'overwhelmed';
  return '';
}
// Inverse Weibull CDF: one persistent-seed draw determines the waiting time.
// Its hazard increases with elapsed time; polling/restarts cannot improve the draw.
export function responsePlan({seed,event,life,mood=0,emotion,priorCue='',now=Date.now(),enabled=true}){
  if(emotion?.enabled){mood=emotion.valence;priorCue=emotion.cue??'';}
  const id=event?.id??'none',text=event?.directText??event?.text??'',cue=emotionalCue(text)||priorCue,activity=life?.activity??'';
  if(urgent(text))return{due:now,at:now,reason:'immediate',urgent:true,cue:'',activity,activityUntil:life?.untilAt};
  if(!enabled)return{due:now,at:now,reason:'immediate',cue,activity,activityUntil:life?.untilAt};
  let scale=1200,cap=4500,reason='normal';
  if(mood<-.15){scale=45000+Math.min(.6,-mood)*65000;cap=150000;reason='low-mood';}
  else if(emotion?.enabled&&emotion.energy<.4){scale=22000;cap=75000;reason='tired';}
  if(cue){scale=cue==='flustered'?13000:20000;cap=55000;reason=cue;}
  const busy=/吃早餐|吃午饭|吃晚饭|洗澡/.test(activity);
  if(busy&&draw(seed,id+':busy')<(/洗澡/.test(activity)?.78:.45)){
    scale=/洗澡/.test(activity)?80000:50000;cap=180000;reason='busy';
    if(life.untilAt)cap=Math.max(5000,Math.min(cap,life.untilAt-now+15000));
  }
  const u=Math.min(.999999,Math.max(.000001,draw(seed,id+':delay'))),delay=Math.min(cap,Math.max(reason==='normal'?150:2000,Math.round(scale*Math.pow(-Math.log(1-u),1/1.6))));
  return{at:now,due:now+delay,reason,cue,activity,activityUntil:life?.untilAt};
}
export function timingHint(plan,now=Date.now()){
  if(!plan)return '';
  if(plan.urgent)return '这条需要及时帮助，收起玩笑和拟人表演，直接认真回应现实需要';
  const parts=[];
  // The same cue can carry over from an earlier turn. It describes the role's
  // state, so it cannot establish what the other person just said or felt.
  if(plan.cue==='flustered')parts.push('你有点慌，按角色的性情接眼前的话，不嘲笑真心、不承诺恋爱或永远陪伴');
  if(plan.cue==='overwhelmed')parts.push('你有点不知所措，留意对方这次实际需要什么，不升级争吵或鼓励依赖');
  if(plan.reason==='low-mood')parts.push('你这会儿有点闷，语气可短一点、没那么活跃，但具体问题仍认真回应，不拿心情惩罚对方');
  if(plan.reason==='tired')parts.push('这会儿有些疲倦，慢一点接话也可以温暖，不把疲倦说成讨厌对方');
  if(plan.reason==='busy'&&now-plan.at>=75000){const done=plan.activityUntil&&now>=plan.activityUntil;parts.push(`这条消息到来时你在${plan.activity}；现在${done?'已经结束':'还没结束'}。合适时只轻带一句${done?'刚刚在':'还在'}${plan.activity}，不要编其他失联借口`);}
  return parts.join('；');
}
export function voiceChoice({text='',source,seed,now=Date.now(),lastAt=0,enabled=false,proactive=false,chance=.008}){
  if(!enabled)return{use:false,reason:'disabled'};
  const addressed=String(text).trim();
  if(/(?:别|不要|不用|禁止)(?:再|给我|发|用|说|转成)*(?:中文|普通话|日语|日文|英文|英语)?语音|用文字|文字(?:回复|说)|打字(?:回复|说|就好|就行|吧)|(?:只要|只发|只用|只回)文字/.test(text)
    ||/^(?:please[, ]+)?(?:no voice (?:notes?|messages?)\b|(?:don't|don’t|do not) (?:send|record|use|reply with)\b.{0,30}\bvoice\b|(?:reply|respond) (?:in|with) text\b)/iu.test(addressed)
    ||/^(?:音声(?:メッセージ)?(?:は|を)?(?:いらない|不要|送らないで)|(?:文字|テキスト)で(?:返事|返信)(?:して|お願い))/u.test(addressed))
    return{use:false,reason:'text-requested'};
  const requested=/^\s*语音[。！!？?]?\s*$|(?:发|用|来|说|回|听|转成|读|念).{0,8}语音|语音.{0,8}(?:回复|回我|说|读|念)|(?:读|念)(?:给我听|出来)/.test(text)
    ||/(?:^|[，,。！？!?；;\n])\s*(?:请|麻烦|可以|能不能|可不可以|能|再|给我|帮我)*(?:发|来|回|录)(?:给我)?(?:一[条句段]|个)?(?:同样意思的|同一个意思的|刚才那句的|一样的|对应的)?(?:中文|汉语|普通话|日语|日文|英语|英文)语音/u.test(addressed)
    ||/^(?:(?:can|could|would|will) you |please[, ]+)?(?:send (?:me )?|record |reply (?:with|in) )(?:a |an |your )?voice (?:message|note|reply)\b/iu.test(addressed)
    ||/^(?:日本語で|英語で|中国語で)?(?:音声(?:メッセージ)?で(?:返事|返信)(?:して|お願い)|音声メッセージを送って)/u.test(addressed);
  if(requested||source?.voice)return{use:true,forced:true,reason:requested?'requested':'voice-in'};
  if(chance>0&&now-lastAt>10*60000&&draw(seed,(source?.id??String(now))+':voice')<Math.min(.08,chance))return{use:true,forced:false,reason:proactive?'proactive-rare':'rare'};
  return{use:false,reason:'text'};
}
const speechHandoffs = {
  zh: {structured:'这段用文字更清楚，我发文字给你看。', details:'详细的我发文字给你。'},
  en: {structured:"This is easier to follow in writing. I'll send you the text.", details:" I'll send the rest as text."},
  ja: {structured:'文字のほうが分かりやすいから、書いて送るね。', details:'続きは文字で送るね。'}
};
export function spokenReply(text,{language='zh'}={}){
  const clean=String(text).replace(/\[表情包:[^\]]*\]/g,'').trim();
  if(!clean)return null;
  const handoff=speechHandoffs[language]??speechHandoffs.zh;
  if(/```|https?:\/\/|^\s*[-*#]|\n\s*\d+[.、]/m.test(clean))return{text:handoff.structured,alsoText:true};
  if(clean.length<=155)return{text:clean,alsoText:false};
  const complete=clean.slice(0,110).match(/^[\s\S]*(?:[。！？!?]|\.(?=\s))/u)?.[0];
  const excerpt=language==='en'?clean.slice(0,95).replace(/\s+\S*$/u,''):clean.slice(0,95);
  return{text:(complete??excerpt)+handoff.details,alsoText:true};
}
