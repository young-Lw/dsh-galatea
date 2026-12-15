// Read-only projection of existing state. Never settles scores or writes memory.
import {continuityOn,continuityConfig} from './continuity-controls.mjs';
import {lifeAffectView} from './life-affect.mjs';
const HOUR=3600000,clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),round=v=>Math.round(v*1000)/1000;
const labels={joy:'开心',tired:'有些疲倦',anticipation:'期待',disappointment:'有点失落',calm:'平静',touched:'心里暖暖的',flustered:'有点慌乱'};
const values={joy:[.4,.02,.12],tired:[0,-.4,-.13],anticipation:[.25,.08,.1],disappointment:[-.45,-.03,-.14],calm:[.05,0,0],touched:[.3,0,.1],flustered:[.05,.02,-.08]};
const finite=(v,fallback=0)=>Number.isFinite(v)?v:fallback;
export function effectiveEmotion({mood={},life={},feelings=[],lifeAffect={},controls={},now=Date.now()}={}){
 const enabled=continuityOn(controls,'emotionUnifiedEnabled'),meal=clamp(finite(mood.mealBoost),0,.3),base=clamp(finite(mood.base,finite(mood.valence)-meal),-.7,.7);
 if(!enabled)return{enabled:false,at:now,valence:finite(mood.valence),base,mealBoost:meal,feeling:mood.feeling??'平和放松',reasons:mood.reasons??[],interests:mood.interests??[]};
 // Repeated adjacent labels do not stack bonuses. Private reasons stay in memory.
 const half=continuityConfig(controls).feelingHalfLifeHours,seen=new Set(),local=[];
 if(continuityOn(controls,'feelingMemoryEnabled'))for(const f of (Array.isArray(feelings)?feelings:[]).slice(-5).reverse()){
  if(!f||!values[f.label]||seen.has(f.label)||!Number.isFinite(f.at)||f.at>now||now-f.at>=Math.min(24,3*half)*HOUR)continue;
  seen.add(f.label);local.push({label:f.label,strength:Math.pow(.5,(now-f.at)/(half*HOUR)),at:f.at});if(local.length===2)break;
 }
 const weight=local.reduce((n,f)=>n+f.strength,0),blend=Math.min(.45,weight*.25),target=weight?local.reduce((n,f)=>n+values[f.label][0]*f.strength,0)/weight:0;
 // Settled base effects are blended, not settled again. Rice contributes once.
 const activity=controls.expandedLifeEnabled===false?{}:lifeAffect??{};
 const settledBase=clamp(base+finite(activity.valence),-.7,.7);
 const valence=round(clamp(settledBase*(1-blend)+target*blend+meal,-.7,.7));
 const hour=Number(String(life.localTime??'12:00').slice(0,2)),sleeping=life.activity==='睡觉',clockPenalty=hour<7||hour>=23?.2:hour>=21?.1:0;
 const energy=round(clamp((sleeping?.18:.68)-clockPenalty+finite(activity.energy)+local.reduce((n,f)=>n+values[f.label][1]*f.strength,0),.1,.95));
 const busy=Boolean(life.meal)||life.activity==='洗澡',willingness=round(clamp(.58+valence*.25+(energy-.6)*.2+local.reduce((n,f)=>n+values[f.label][2]*f.strength,0)-(busy?.12:0)-(sleeping?.3:0),.1,.9));
 const states=local.map(f=>labels[f.label]);if(meal)states.push(mood.mealFeeling||'吃饭很满足');
 for(const label of activity.states??[])if(!states.includes(label))states.push(label);
 if(energy<.4&&!states.includes(labels.tired))states.push('有些疲倦');
 const feeling=states.slice(0,3).join('，')||(valence>.2?'轻松愉快':valence<-.15?'有点闷，想缓一缓':'平和放松');
 const levels={pleasure:valence>.2?'轻快':valence<-.15?'低落':'平稳',energy:energy<.4?'想歇一歇':energy>.75?'很有精神':'还不错',social:willingness<.4?'想慢慢聊':willingness>.7?'挺想聊聊':'随意聊聊'};
 const reasons=[...(meal?[mood.mealReason||'正在吃饭，心情轻快一些']:[]),...(activity.reasons??[]),...(energy<.4?['这会儿精力少一些']:[])].slice(0,2);
 return{enabled:true,at:now,valence,base,mealBoost:meal,energy,willingness,feeling,levels,localStates:local.map(f=>f.label),cue:local.some(f=>f.label==='flustered'&&now-f.at<5*60000)?'flustered':'',reasons,interests:mood.interests??[]};
}
export function readEmotion(rt,key,{now=Date.now()}={}){
 rt.psyche.sync?.(rt.life,now);const life=rt.life.snapshot(now),mood=rt.psyche.snapshot(rt.life,now);
 const feelings=/^(group|private):[1-9]\d{4,14}$/.test(key??'')?rt.continuity?.data?.scopes?.[key]?.feelings??[]:[];
 const lifeAffect=lifeAffectView(rt.expansion?.diary?.data??rt.life.diary?.data,now);
 return effectiveEmotion({mood,life,feelings,lifeAffect,controls:rt.cfg.controls,now});
}
// Same public view for both platforms. No sync(), session feelings, private
// causes, free-form assessments, dialogue, project titles or source handles.
export const roleViews=['mood','interests','both'];
export function publicRoleState(rt,view,now=Date.now()){
 if(!roleViews.includes(view))throw Error('INVALID_ROLE_VIEW');
 const life=rt.life.snapshot(now),zone=life.zone;
 const stamp=t=>Number.isSafeInteger(t)&&t>0&&t<=now?new Date(t).toLocaleString('sv-SE',{timeZone:zone}):null;
 const result={查询时间:stamp(now),时区:zone};
 if(view!=='interests'){
  const controls=rt.cfg.controls??{},mood=rt.psyche.snapshot(rt.life,now);
  const active=controls.expandedLifeEnabled!==false&&continuityOn(controls,'emotionUnifiedEnabled');
  const lifeAffect=active?lifeAffectView(rt.expansion?.diary?.data??rt.life.diary?.data,now):{};
  const state=effectiveEmotion({mood:{...mood,mealFeeling:'吃饭很满足'},life,lifeAffect,controls,now});
  const meal=mood.mealBoost?life.meal?.start:0;
  // The decay cursor advances on reads. Only report actual input changes.
  const psyche=rt.psyche.data;
  const times=[psyche.lastSocial?.at,...(psyche.moments??[]).map(x=>x.at),lifeAffect.updatedAt,meal].filter(t=>stamp(t));
  result.心情={感受:state.feeling,来源:['角色心情',...(lifeAffect.updatedAt?['生活感受']:[]),...(meal?['用餐']:[])].join('、'),更新于:stamp(Math.max(...times))};
 }
 if(view!=='mood')result.兴趣=rt.selfMemory.shareable(now).map(x=>({主题:x.topic,来源:x.source,更新于:stamp(x.at)}));
 return result;
}
// Only dedicated short queries bypass chat. Never match quoted or mixed instructions.
export function roleQuery(body,aliases=[]){
 let text=String(body??'').trim().replace(/[？?。！!]+$/u,'');
 const name=aliases.find(v=>v&&text.startsWith(v));
 if(name)text=text.slice(name.length).replace(/^[，,\s]+/u,'');
 const m=/^(?:查(?:看|询)?(?:一下)?|看看)(?:你(?:的)?)?(?:当前|现在|最近)?(心情|兴趣|爱好)(?:[和与、及](心情|兴趣|爱好))?$/u.exec(text);
 if(!m)return null;
 return m[2]&&m.slice(1).includes('心情')?'both':m[1]==='心情'?'mood':'interests';
}
export function roleQueryReply(rt,view,now){
 const {心情,兴趣,时区,查询时间}=publicRoleState(rt,view,now);
 const when=t=>t?'，更新于 '+t:'';
 const rows=[];
 if(心情)rows.push('现在'+心情.感受+'（'+心情.来源+when(心情.更新于)+'）');
 if(兴趣)rows.push(兴趣.length?'我的兴趣有'+兴趣.map(i=>i.主题+'（'+i.来源+when(i.更新于)+'）').join('、'):'暂时还没有可以分享的兴趣。');
 return [...rows,'查询于 '+查询时间+' · '+时区].join('\n');
}
export function emotionHint(e,{urgent=false}={}){
 if(!e?.enabled||urgent)return '';
 const details=[e.feeling];
 if(e.levels.energy!=='还不错')details.push(e.levels.energy);
 if(e.levels.social!=='随意聊聊')details.push(e.levels.social);
 const state=details.join('，');
 // Keep a factual baseline for direct questions about mood. Ordinary turns
 // need no acting direction when the state itself is unremarkable.
 if(details.length===1&&[labels.calm,'平和放松'].includes(e.feeling))return state;
 return state+'。闲聊可让人从措辞、停顿或一个顺口的语气词听出来。合角色、合眼前这句话才用，也可以直接说事。';
}
export function emotionVoice(e,{style,speed,pause,cue='',urgent=false,prosody=true}={}){
 if(!e?.enabled)return{style,speed,pause,cue,urgent};
 return{style,speed:prosody&&!urgent?(Number.isFinite(speed)?clamp(speed,.92,e.energy<.4?1:1.08):e.energy<.4?.96:1):undefined,pause:prosody&&!urgent?(Number.isFinite(pause)?clamp(pause,.15,.35):e.energy<.4?.28:undefined):undefined,cue:cue||e.cue,urgent,emotion:e,valence:e.valence};
}
