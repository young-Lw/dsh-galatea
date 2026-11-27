// Same-response semantic proposals, not an extra classifier or a truth oracle.
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v),fields=(v,keys)=>plain(v)&&Object.keys(v).every(k=>keys.includes(k));
const text=(v,n)=>typeof v==='string'&&!!v.trim()&&v.length<=n&&!/[<>\x00-\x1f]|\bsk-[\w-]{10,}|Bearer\s+[\w.-]+|[A-Z]:[\\/]/i.test(v);
const compatible=(a,b)=>!a?.range||!b?.range||a.range.start===b.range.start&&a.range.end===b.range.end;
const visible=(round,name,id)=>round.payload.previous?.[name]?.some(q=>q.id===id);
const sourceOK=(q,refs)=>refs?.length>0&&refs.some(r=>(q.kind!=='audio'||r.kind!=='frame')&&(q.kind!=='visual'||r.kind==='frame')&&(!q.range||(r.kind==='frame'?r.from>=q.range.start:r.to>q.range.start)&&r.from<q.range.end));
const refsFor=(ids,round)=>Array.isArray(ids)&&ids.length>0&&ids.length<=4&&new Set(ids).size===ids.length&&ids.every(id=>round.sources.has(id))?ids.map(id=>round.sources.get(id)):null;
export const VIDEO_QUESTIONS_PROMPT=`questions最多2项，原顺序取前缀；先选有变化的回答/修正或必要sameAs，未变问题无需逐条review。previous.capacity仅内部回执，截去项未校验未执行，不自动补做或扩槽，不向聊天者播报。旧问题只用previous展示ID；新问题open带text及kind（visual/audio/interpretation）。同一缺口换词仍用原id；只在要补材料时给gaps，带原questionId、类型和已有范围，不重复remaining另开问题。
review带id、outcome（answered/partial/unanswered）、remaining；answerObservation是本轮observations从0起索引，无新答案可省略。answered需真正回答问题，指向本轮接纳的直接画面/逐字文稿要点，remaining为空且无同问题gap；推断、到材或未知不算答案，partial/unanswered保留剩余缺口。来源只证明对应内容与时刻。
两个已展示未决确为同一问题且同类型同范围才用sameAs；链接不等于回答，不继承解决状态。旧resolve不能直接关闭。
以下仅格式片段，占位ID、文字和范围须换成本次真实材料，不照抄结论。
格式片段：{"observations":[{"action":"replace","id":"c0000000000000000","text":"本轮直接读到的内容","basis":"visual","evidence":["v00000000"]}],"questions":[{"action":"review","id":"q0000000000000000","outcome":"answered","answerObservation":0,"remaining":[]}]}
格式片段：{"questions":[{"action":"review","id":"q0000000000000000","outcome":"partial","remaining":["仍缺的内容"]}],"gaps":[{"questionId":"q0000000000000000","kind":"visual","start":0,"end":10,"help":0.5,"reason":"仍缺的内容"}]}
格式片段：{"questions":[{"action":"sameAs","id":"q0000000000000001","target":"q0000000000000000"}]}`;
export function updateVideoQuestions(ledger,{suggestions,gaps,round,accepted,context,roundNumber,hash}){
 const receipt={reviewed:0,answered:0,partial:0,unanswered:0,opened:0,linked:0,rejected:0,legacyRetained:0,duplicates:0,answerInvalidated:0};
 ledger.questionProtocol=2;
 for(const q of ledger.questions)if(q.status==='resolved'&&q.resolution?.protocol===2&&Array.isArray(ledger.claims)&&!ledger.claims.some(c=>c.id===q.resolution.claim&&c.status==='active')){q.status='answer-stale';q.resolution.stale=true;q.resolution.invalidatedAtRound=roundNumber;receipt.answerInvalidated++;}
 for(const q of ledger.questions)if(q.status==='open'&&q.context&&q.context!==context)q.status='context-stale';
 const get=id=>ledger.questions.find(q=>q.id===id&&(!q.context||q.context===context)&&(q.status==='open'||(q.status==='answer-stale'||q.status==='resolved'&&!q.resolution?.protocol)&&visible(round,'legacyQuestions',id)));
 const shown=q=>q&&(visible(round,'questions',q.id)||['resolved','answer-stale'].includes(q.status)&&visible(round,'legacyQuestions',q.id));
 const linkedGaps=new Set();
 for(const g of gaps){if(g.questionId){const q=get(g.questionId);if(shown(q)&&q.kind===g.kind&&compatible(q,{range:{start:g.start,end:g.end}}))linkedGaps.add(q.id);}}
 const reopen=(q,closing=false)=>{if(['resolved','answer-stale'].includes(q.status)){if(!closing&&ledger.questions.filter(x=>x.status==='open').length>=4)return false;q.legacyResolution??={answer:q.answer,refs:q.refs,...(q.resolution?{resolution:q.resolution}:{})};q.status='open';}q.context=context;return true;};
 for(const v of suggestions){
  if(v?.action==='resolve'){
   const q=get(v.id),refs=refsFor(v.evidence,round);
   if(!fields(v,['action','id','evidence','answer','quote'])||!shown(q)||!text(v.answer,100)||!sourceOK(q,q.kind==='audio'?refs?.filter(r=>text(v.quote,160)&&r.text?.includes(v.quote)):refs)||!reopen(q)){receipt.rejected++;continue;}
   q.lastReview={outcome:'unanswered',remaining:[q.text],legacy:true,atRound:roundNumber};receipt.legacyRetained++;continue;
  }
  if(v?.action!=='review')continue;
  const q=get(v.id),remaining=v.remaining,claim=Number.isInteger(v.answerObservation)?accepted.get(v.answerObservation):null;
  if(!fields(v,['action','id','outcome','answerObservation','remaining'])||!shown(q)||!['answered','partial','unanswered'].includes(v.outcome)||!Array.isArray(remaining)||remaining.length>2||!remaining.every(s=>text(s,90))||v.answerObservation!==undefined&&(!Number.isInteger(v.answerObservation)||v.answerObservation<0||v.answerObservation>2||!claim)||claim&&!sourceOK(q,claim.basis==='speech'?claim.refs.filter(r=>r.quote===claim.text):claim.refs)){receipt.rejected++;continue;}
  // Closure requires a newly admitted direct answer. Presence of a valid frame alone is insufficient.
  if(v.outcome==='answered'&&(!claim||!['visual','speech'].includes(claim.basis)||remaining.length||linkedGaps.has(q.id))){receipt.rejected++;continue;}
  if(v.outcome!=='answered'&&!remaining.length){receipt.rejected++;continue;}
  if(!reopen(q,v.outcome==='answered')){receipt.rejected++;continue;}
  q.lastReview={outcome:v.outcome,remaining,...(claim?{claim:claim.id}:{}),atRound:roundNumber};receipt.reviewed++;
  if(v.outcome==='answered'){q.status='resolved';q.answer=claim.text;q.refs=claim.refs;q.resolution={protocol:2,claim:claim.id,atRound:roundNumber,context};receipt.answered++;}
  else receipt[v.outcome]++;
 }
 for(const v of suggestions)if(v?.action==='sameAs'){
  const q=get(v.id),target=get(v.target);
  if(!fields(v,['action','id','target'])||!q||!target||q===target||q.status!=='open'||target.status!=='open'||ledger.questions.some(x=>x.status==='linked'&&x.target===q.id)||!visible(round,'questions',q.id)||!visible(round,'questions',target.id)||q.kind!==target.kind||!compatible(q,target)){receipt.rejected++;continue;}
  q.status='linked';q.target=target.id;q.linkedAtRound=roundNumber;q.context=context;receipt.linked++;
 }
 const same=(a,b)=>a.kind===b.kind&&a.text.trim().replace(/\s+/g,' ')===b.text.trim().replace(/\s+/g,' ')&&compatible(a,b);
 const admit=q=>{const stale=ledger.questions.find(x=>x.status==='answer-stale'&&(!x.context||x.context===context)&&(x.id===q.id||same(x,q)));if(stale){if(!reopen(stale)){receipt.rejected++;return;}stale.lastReview={outcome:'unanswered',remaining:[stale.text],reason:'answer-source-changed',atRound:roundNumber};receipt.opened++;return;}if(ledger.questions.some(x=>(!x.context||x.context===context)&&x.status!=='context-stale'&&(x.status!=='linked'||ledger.questions.some(t=>t.id===x.target))&&(x.id===q.id||same(x,q)))){receipt.duplicates++;return;}if(ledger.questions.filter(x=>x.status==='open').length>=4){receipt.rejected++;return;}ledger.questions.push({...q,context,protocol:2});receipt.opened++;};
 for(const g of gaps){
  if(g.questionId){if(!linkedGaps.has(g.questionId))receipt.rejected++;continue;}
  if(text(g.reason,120))admit({id:'q'+hash([context,g.kind,g.start,g.end,g.reason]),text:g.reason,kind:g.kind,range:{start:g.start,end:g.end},status:'open',round:roundNumber});
 }
 for(const v of suggestions)if(v?.action==='open'){
  if(fields(v,['action','text','kind'])&&text(v.text,90)&&['visual','audio','interpretation'].includes(v.kind??'interpretation'))admit({id:'q'+hash([context,v.text]),text:v.text,kind:v.kind??'interpretation',status:'open',round:roundNumber});else receipt.rejected++;
 }else if(!['review','sameAs','resolve'].includes(v?.action))receipt.rejected++;
 const open=ledger.questions.filter(q=>q.status==='open');ledger.questions=[...ledger.questions.filter(q=>q.status!=='open').slice(-(8-open.length)),...open];
 return receipt;
}
