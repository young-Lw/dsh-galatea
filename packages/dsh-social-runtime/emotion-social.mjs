// Source-bound settlement and thinning of existing proactive opportunities only.
import crypto from'node:crypto';import{atomicJson}from'./store.mjs';import{continuityOn,continuityConfig}from'./continuity-controls.mjs';import{readEmotion}from'./effective-emotion.mjs';
const HOUR=3600000,DAY=24*HOUR,SCOPE=/^(private|group):[1-9]\d{4,14}$/,clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),hash=v=>crypto.createHash('sha256').update(v).digest('hex');
export const settlementOn=c=>continuityOn(c,'emotionSettlementEnabled');
const persist=(p,next)=>{try{atomicJson(p.file,next);p.data=next;return true;}catch{return false;}};
const settlementScope=key=>SCOPE.test(key)||/^weixin:[a-f0-9]{64}$/.test(key);
function ledger(p){const d=p.data.socialSettlements;if(d===undefined)return{version:1,scopes:{}};if(d?.version!==1||!d.scopes||Array.isArray(d.scopes)||Object.keys(d.scopes).length>256||!Object.entries(d.scopes).every(([k,v])=>settlementScope(k)&&Number.isSafeInteger(v?.through)&&v.through>=0&&Number.isFinite(v.at)))return null;return structuredClone(d);}
export function settleSocial(p,key,sources,effect,{now=p.now(),legacyThrough=0}={}){
 const deny=reason=>({accepted:false,reason,amount:0});
 if(!settlementScope(key)||!Array.isArray(sources)||!sources.length||sources.length>16||!effect||!Number.isFinite(effect.mood)||Math.abs(effect.mood)>.08||!Number.isFinite(effect.confidence)||effect.confidence<.7||effect.confidence>1||!Array.isArray(effect.evidence)||new Set(effect.evidence).size!==effect.evidence.length)return deny('invalid');
 if(!Number.isSafeInteger(legacyThrough)||legacyThrough<0)return deny('invalid');
 const qq=sources.at(-1).qq,ids=new Set(sources.map(s=>s.id));if(ids.size!==sources.length||sources.some(s=>typeof s.id!=='string'||!s.id))return deny('source');
 if(!/^[1-9]\d{4,14}$/.test(qq??'')||!effect.evidence?.length||effect.evidence.some(id=>!ids.has(id))||sources.some(s=>s.qq!==qq||s.direction!=='in'||!Number.isSafeInteger(s.seq)||s.seq<=0||!Number.isFinite(s.receivedAt??s.at)||(s.receivedAt??s.at)>now+1000||now-(s.receivedAt??s.at)>15*60000))return deny('source');
 const current=ledger(p);if(!current)return deny('ledger-invalid');
 const through=current.scopes[key]?.through??0,batch=hash(key+':'+[...ids].sort().join(','));
 if(sources.some(s=>s.seq<=Math.max(through,legacyThrough)||(p.data.seenChat??[]).includes(s.id+':direct'))||(p.data.seenEffects??[]).includes(batch))return deny('already-settled');
 // Do not evict a recent scope and then accidentally re-admit its old sources.
 for(const[k,v]of Object.entries(current.scopes))if(now-v.at>2*DAY)delete current.scopes[k];
 if(!current.scopes[key]&&Object.keys(current.scopes).length>=256)return deny('ledger-full');
 const next=structuredClone(p.data),hour=Math.floor(now/HOUR),budget=next.effectMoodBudget?.hour===hour?{...next.effectMoodBudget}:{hour,used:0},at=next.effectMoodAt?.[qq]??0;
 if(!Number.isFinite(budget.used)||budget.used<0||budget.used>.240001||!Number.isFinite(at))return deny('budget-invalid');
 let amount=now-at<3*60000?0:Math.sign(effect.mood)*Math.min(Math.abs(effect.mood),Math.max(0,.24-budget.used));
 next.valence=clamp((Number(next.valence)||0)*Math.pow(.5,Math.max(0,now-(next.at??now))/(3*HOUR))+amount,-.7,.7);next.at=now;
 current.scopes[key]={through:Math.max(...sources.map(s=>s.seq)),at:now};next.socialSettlements=current;
 next.seenChat=[...(next.seenChat??[]),...sources.map(s=>s.id+':direct')].slice(-240);next.seenEffects=[...(next.seenEffects??[]),batch].slice(-256);
 budget.used+=Math.abs(amount);next.effectMoodBudget=budget;next.effectMoodAt={...next.effectMoodAt,...(amount?{[qq]:now}:{})};next.effectMoodAt=Object.fromEntries(Object.entries(next.effectMoodAt).filter(([,v])=>now-v<HOUR).slice(-100));
 if(amount)next.lastSocial={at:now,reason:amount>0?'最近的交流让心情轻快一些':'最近的交流让心情有些波动'};
 if(!persist(p,next))return deny('write-failed');
 return{accepted:true,reason:amount?'settled':'settled-zero',amount};
}
export function willingnessFactor(w,floor=.6){if(!Number.isFinite(w))return 1;return Math.min(1,clamp(floor,.3,1)+(1-clamp(floor,.3,1))*clamp(w/.5,0,1));}
const gateOn=c=>continuityOn(c,'emotionProactiveEnabled')&&continuityOn(c,'emotionUnifiedEnabled');
function choices(p){const d=p.data.emotionChoices??[];return Array.isArray(d)&&d.length<=256&&d.every(r=>/^[a-f0-9]{64}$/.test(r?.id??'')&&Number.isFinite(r.at)&&typeof r.allow==='boolean'&&Number.isFinite(r.factor)&&r.factor>=.3&&r.factor<=1)?structuredClone(d):null;}
const draw=(rt,key,id)=>crypto.createHmac('sha256',rt.life.data.seed).update('emotion-opportunity:'+key+':'+id).digest().readUInt32BE()/4294967296;
function currentFactor(rt,key,now){const e=readEmotion(rt,key,{now});return e.enabled?willingnessFactor(e.willingness,continuityConfig(rt.cfg.controls).emotionOpportunityFloor):1;}
export function emotionOpportunity(rt,key,id,{now=Date.now()}={}){
 if(!gateOn(rt.cfg.controls))return{allow:true,factor:1,reason:'disabled'};
 if(!SCOPE.test(key)||typeof id!=='string'||!id||id.length>120)return{allow:false,factor:0,reason:'invalid-opportunity'};
 // Old/offline fixtures without a psyche cannot create any new budget here.
 if(!rt.psyche?.snapshot||!rt.life?.data?.seed)return{allow:true,factor:1,reason:'unavailable'};
 const list=choices(rt.psyche);if(!list)return{allow:false,factor:0,reason:'state-invalid'};
 const token=hash(key+':'+id),old=list.find(r=>r.id===token);if(old)return{...old,reason:old.allow?'allowed':'social-rest'};
 const recent=list.filter(r=>now-r.at<2*DAY);if(recent.length>=256)return{allow:false,factor:0,reason:'state-full'};
 const factor=currentFactor(rt,key,now),row={id:token,at:now,factor,allow:draw(rt,key,id)<factor},next=structuredClone(rt.psyche.data);next.emotionChoices=[...recent,row];
 if(!persist(rt.psyche,next))return{allow:false,factor,reason:'write-failed'};
 return{...row,reason:row.allow?'allowed':'social-rest'};
}
export function emotionDeliveryGate(rt,key,id,now=Date.now()){
 if(!gateOn(rt.cfg.controls)||!id||!rt.psyche?.snapshot||!rt.life?.data?.seed)return null;
 const list=choices(rt.psyche),old=list?.find(r=>r.id===hash(key+':'+id));
 if(!old?.allow)return'social-rest';
 return draw(rt,key,id)<Math.min(old.factor,currentFactor(rt,key,now))?null:'social-rest';
}
