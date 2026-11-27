import crypto from'node:crypto';
const DAY=86400000,HOUR=3600000;
export const HABIT_VALUES={humor:['quiet','light','playful'],response:['direct','company'],boundary:['normal','no_followup','no_teasing']};
const fields=Object.keys(HABIT_VALUES),hash=s=>crypto.createHash('sha256').update(String(s)).digest('hex').slice(0,24),day=t=>new Date(t).toLocaleDateString('sv-SE',{timeZone:'Asia/Hong_Kong'});
const explicitActive=(v,now)=>v?.basis==='explicit'&&!v.cleared&&(v.expires===0||v.expires>now);
export function proposeHabit(h,{actual=[],key,qq,at,stored={},defaultDays=7,observed=true}={}){
 if(!h||typeof h!=='object'||Array.isArray(h)||Object.keys(h).some(k=>!fields.concat(['quote','days','basis','reset']).includes(k))||typeof h.quote!=='string'||h.quote.length<2||h.quote.length>160)return null;
 const sources=actual.filter(s=>s.qq===qq&&!s.private&&!s.confidential&&String(s.directText??s.text??'').includes(h.quote));if(!sources.length)return null;
 const basis=h.basis??'explicit';if(!['explicit','observed'].includes(basis)||basis==='observed'&&!observed||h.days!==undefined&&(!Number.isInteger(h.days)||h.days<0||h.days>30))return null;
 const reset=h.reset??[];if(!Array.isArray(reset)||reset.length>3||reset.some(k=>!fields.includes(k))||basis==='observed'&&(reset.length||h.boundary!==undefined))return null;
 const values={};for(const k of fields)if(h[k]!==undefined){if(!HABIT_VALUES[k].includes(h[k])||reset.includes(k))return null;values[k]=h[k];}
 if(!Object.keys(values).length&&!reset.length)return null;
 const sourceAt=Math.min(at,Math.max(...sources.map(s=>Number.isFinite(s.receivedAt)?s.receivedAt:Number.isFinite(s.at)?s.at:at)));
 const source=hash(key+':'+sources.map(s=>s.id).sort().join(',')),days=basis==='observed'?defaultDays:h.days??defaultDays;
 return{values,reset:[...new Set(reset)],basis,days,at,sourceAt,source,base:Object.fromEntries([...Object.keys(values),...reset].map(k=>[k,stored.fields?.[k]?.revision??0]))};
}
export function commitHabit(old={},p,{now,defaultDays=7,observed=true}={}){
 if(!p)return{value:old,changed:false};const next=structuredClone(old);next.fields??={};next.observations??={};let changed=false;
 for(const k of [...Object.keys(p.values),...p.reset]){
  const current=next.fields[k],revision=current?.revision??0;if(revision!==p.base[k]||p.sourceAt<(current?.sourceAt??-Infinity)||now-p.at>15*60000||p.at>now)continue;
  if(p.basis==='observed'){
   if(!observed||k==='boundary'||explicitActive(current,now))continue;
   const prior=next.observations[k]??{},v=p.values[k],rows=(prior[v]??[]).filter(r=>now-r.at<30*DAY&&r.at<=now);
   if(rows.some(r=>r.source===p.source))continue;
   rows.push({source:p.source,at:p.sourceAt});const buckets=Object.fromEntries(Object.entries(prior).filter(([value])=>HABIT_VALUES[k].includes(value)).map(([value,list])=>[value,list.filter(r=>now-r.at<30*DAY&&r.at<=now).slice(-6)]));buckets[v]=rows.slice(-6);next.observations[k]=buckets;changed=true;
   if(new Set(rows.map(r=>day(r.at))).size<3)continue;
   next[k]=v;next.fields[k]={value:v,basis:'observed',at:now,sourceAt:p.sourceAt,source:p.source,expires:now+defaultDays*DAY,revision:revision+1,days:3};
  }else{
   const cleared=p.reset.includes(k),expires=p.days===0?0:now+p.days*DAY;
   next.fields[k]={...(cleared?{cleared:true}:{value:p.values[k]}),basis:'explicit',at:now,sourceAt:p.sourceAt,source:p.source,expires,revision:revision+1};
   if(cleared)delete next[k];else next[k]=p.values[k];delete next.observations[k];changed=true;
  }
 }
 if(changed){next.at=now;const b=next.fields.boundary;if(b)next.boundaryUntil=b.expires;}return{value:next,changed};
}
export function effectiveHabits(stored={},now=Date.now(),{observed=true}={}){
 const values={},status=[],pending=[];
 for(const k of fields){
  const v=stored.fields?.[k];
  if(v){const state=v.cleared?'cleared':v.expires!==0&&v.expires<=now?'expired':v.basis==='observed'&&!observed?'paused':'active';if(state==='active'&&HABIT_VALUES[k].includes(v.value))values[k]=v.value;else if(k==='boundary'&&state==='expired')values[k]='normal';status.push({field:k,value:v.value??null,basis:v.basis,status:state,expires:v.expires,days:v.days??null});}
  else if(HABIT_VALUES[k].includes(stored[k])){const expired=k==='boundary'&&stored.boundaryUntil&&stored.boundaryUntil<=now;values[k]=expired?'normal':stored[k];status.push({field:k,value:stored[k],basis:'legacy',status:expired?'expired':'active',expires:k==='boundary'?stored.boundaryUntil??0:0});}
  for(const [value,rows]of Object.entries(stored.observations?.[k]??{})){
   const n=new Set(rows.filter(r=>r.at<=now&&now-r.at<30*DAY).map(r=>day(r.at))).size;if(observed&&n>0&&n<3)pending.push({field:k,value,days:n,requiredDays:3});
  }
 }
 return{values,status,pending:pending.slice(0,4)};
}
// These labels describe recurring wording, not the speaker's intent. Only
// confirmed delivery reaches this recorder. Keep counts, never a new sentence.
const STRUCTURES = {
 acknowledgement: '先表态再接话',
 contrast: '先否定再定性',
 verdict: '结尾评价轻重或下定语'
};

// Signals about the character's own delivered phrasing. Bare acknowledgements,
// quoted dialogue and understanding a concrete object are common in real chat.
const understandingLead = /^(?:(?:嗯|行吧|好吧)[，,\s]+)?(?:懂了(?:懂了)?|明白了|(?:这个|这点|这句|这话)?我懂(?:了)?|我明白了)[，,。…！!—\s]+(?=[\p{L}\p{N}])/u;
const receptionComment = /^(?:(?:行吧|嗯|好吧)[，,\s]+)?(?:这(?:个|种|句)?(?:味儿?|意思|梗|玩笑|话)|这个)[，,\s]*(?:我|本[\p{Script=Han}]{1,2})?(?:能接住|接得住)(?=$|[。！!，,…\s])/u;
function expressionStructures(text) {
 const ownWords = text.replace(/“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|`[^`\n]*`/gu, '□');
 const forms = [];
 const first = ownWords.split(/[。！？!?\n]/u)[0];
 if (understandingLead.test(ownWords) || receptionComment.test(ownWords) ||
     /^(?:(?:行|嗯|好)[，,、\s]+)?(?:(?:你说得对|好问题)|(?:(?:这(?:个(?:设定)?|条|句(?:话)?|点|事|话|笔账))?(?:我|本[\p{Script=Han}]{1,2})(?:认|记下了|记住了|收下了|留着|接受这个设定)))(?=$|[，,、：:；;—\s])/u.test(first)) {
   forms.push('acknowledgement');
 }
 if (/(?:不是|并非)[^。！？!?\n]{1,90}?(?:而是|[，,]\s*(?:是|在于))[^，,。！？!?\n]/u.test(ownWords)) forms.push('contrast');
 const last = ownWords.trim().replace(/[。！？!?…]+$/u, '').split(/[。！？!?\n]/u).at(-1);
 if (/(?:^|[，,])\s*(?:这才(?:是|叫|算)[^，,。！？!?]{1,26}|(?:这[^，,。！？!?]{0,10})?比[^，,。！？!?]{1,35}(?:更|都|还|要)?(?:重|轻|狠|稳|动人)(?:多了|得多|了)?)[呀啊吧呢嘛]?$/u.test(last)) {
   forms.push('verdict');
 }
 return forms;
}

export function expressionRecord(text,{at,qq,id}={}){
 if(typeof text!=='string'||!text.trim()||!id)return null;const plain=text.replace(/\[表情包:[^\]]+\]/g,'').trim();if(!plain||plain.length>500||/https?:\/\/|```|^\s*(?:#{1,6}\s|[-*+]\s|\d+[.、)]\s|>\s|\|)/m.test(plain))return null;
 const first=plain.split(/[，,。！？!?：:；;\s]/)[0],opening=/^[\p{L}]{1,6}$/u.test(first)&&!/(病史|住址|密码|密钥|令牌|隐私)/.test(first)?first:'';
 const sentences=(plain.match(/[^。！？!?]+[。！？!?]+|[^。！？!?]+$/g)??[]).length;
 const structures = expressionStructures(plain);
 return{version:2,id:hash(id),at,qq,opening,question:/[？?][”」』’"]?\s*$/.test(plain),sentences:Math.min(3,sentences),...(structures.length?{structures}:{})};
}
export function expressionStats(records=[],qq,{now=Date.now(),hours=24}={}){
 const rows=records.filter(r=>r.version===2&&r.at<=now&&now-r.at<hours*HOUR),personal=qq?rows.filter(r=>r.qq===qq):[];
 function stats(list) {
   if (list.length < 3) return null;
   const tail = list.slice(-6);
   const openings = new Map();
   for (const row of tail) if (row.opening) openings.set(row.opening, (openings.get(row.opening) ?? 0) + 1);
   const repeated = [...openings].filter(([, count]) => count >= 2).sort((a,b) => b[1]-a[1])[0];
   let questionStreak = 0;
   for (const row of [...tail].reverse()) {
     if (!row.question) break;
     questionStreak++;
   }
   let frequent, highest = 2;
   for (const [code, label] of Object.entries(STRUCTURES)) {
     const count = tail.filter(r => Array.isArray(r.structures) && r.structures.includes(code)).length;
     if (count > highest) { frequent = label; highest = count; }
   }
   return {
     samples: tail.length, ...(repeated ? {repeatedOpening:repeated[0],openingCount:repeated[1]} : {}),
     questionStreak, twoSentenceCount:tail.filter(r => r.sentences === 2).length,
     ...(frequent ? {repeatedStructure:frequent,structureCount:highest} : {})
   };
 }
 const own=stats(personal),scope=stats(rows),selected=own??scope,signal=selected&&(selected.repeatedStructure||selected.openingCount>=2||selected.questionStreak>=2||selected.samples>=4&&selected.twoSentenceCount>=selected.samples*.75);return{model:signal?[{target:own?'current-person':'current-chat',...selected}]:[],summary:{samples:rows.length,personalSamples:personal.length,questionStreak:selected?.questionStreak??0,repeatedOpeningCount:selected?.openingCount??0,twoSentenceCount:selected?.twoSentenceCount??0}};
}
