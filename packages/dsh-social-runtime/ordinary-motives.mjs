// One existing event can be offered in the ordinary perspective slot. An offer
// holds no proactive slot. Only the transport knows which words actually left.
import {sourceReceipt,readTopicSource,topicTerms} from './topic-sources.mjs';
import {directText,isForwarded} from './inbound-content.mjs';
import {explicitTopicStop} from './active-social-focus.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';

const normal=s=>String(s??'').normalize('NFKC').toLowerCase();
const common=new Set(['这个','那个','一个','原来','真的','视频','片段','觉得','今天','刚才','知道','怎么','什么','发现','还是','就是','看了','一下']);
const terms=s=>topicTerms(normal(s)).filter(t=>!common.has(t));
const overlap=(a,b)=>{const available=new Set(terms(b));return terms(a).filter(t=>available.has(t)).length;};
const related=(s,label)=>label?.length>=2&&(normal(s).includes(normal(label))||overlap(s,label)>=2);
const stopped=e=>explicitTopicStop(e)||/^(?:不是这个意思|我说错了|我指的是|不对[，,]|先这样|知道啦|不用再说|到此为止)/u.test(directText(e).trim());
const clean=s=>typeof s==='string'&&s.trim().length>=2&&safeCorrectionText(s);

function material(events,row){
 const rt=events.rt;
 if(row.kind==='video'){
  const job=rt.video?.data.jobs.find(j=>j.id===row.reference.id);
  if(!job||job.evidenceStale||job.sourceId||job.sourceQQ||job.readBinding||!/^BV[A-Za-z0-9]{10}$/.test(job.metadata?.bvid??'')||
     !job.frameTimes?.length&&(!job.coverage?.transcriptSource||job.coverage.transcriptSource==='none'))return null;
  const topic=job.metadata.title?.slice(0,40),detail=row.summary.split('；发现：').at(-1);
  if(!topic||!row.summary.startsWith('实际读过《'+topic+'》片段；')||!detail||!job.result?.summary?.includes(detail))return null;
  return {topic,detail,basis:'已读的自主视频片段',kind:'视频中的发现'};
 }
 if(row.kind==='life'){
  const e=Object.values(events.expansion?.diary?.data.days??{}).flatMap(d=>d.events??[]).find(e=>e.id===row.reference.id);
  if(!rt.cfg.controls.expandedLifeEnabled||!rt.continuity?.enabled('lifeExperienceEnabled')||!e||e.affectInterrupted)return null;
  return {topic:e.title,detail:rt.continuity.data.experiences?.find(x=>x.event===e.id&&x.title===e.title&&x.activity===e.activity)?.detail??[e.activity,e.type,e.title].filter(Boolean).join(' · '),basis:'已结束的角色日常',kind:'已发生的角色经历'};
 }
 const c=rt.continuity?.scope(row.scope).concerns.find(c=>c.id===row.reference.id);
 if(!c)return null;
 return {topic:c.text,detail:row.summary.split('本人新进展：').at(-1),basis:'当事人在原会话报告的结果',kind:'朋友的新进展'};
}

// Require detail beyond the title. A possible paraphrase with weak evidence
// is retired separately, without accounting it as spoken or offering it again.
function mention(body,m){
 const words=normal(body),detail=normal(m.detail).replaceAll(normal(m.topic),' ').trim();
 const uncertain=/不(?:能|会|是|对|确定|知道|觉得|一定)|没|并非|未必|是否|只是猜|也许|可能|假如|如果|据说|听说|有人说|你刚才说|[?？]/u;
 const sentences=words.match(/[^。！？!?；;\n]+[?？]?/gu)??[];
 const clauses=detail.split(/[。！？!?；;\n]/u).map(x=>x.trim()).filter(x=>x.length>=4);
 if(sentences.some(sentence=>!uncertain.test(sentence)&&clauses.some(clause=>sentence.includes(clause))))return 'mentioned';
 const count=overlap(words.replaceAll(normal(m.topic),' '),detail);
 return count>=2||related(words,m.topic)?'ambiguous':'omitted';
}

function deliveredWords(entry){
 return entry.segments.flatMap(s=>s.type==='text'?[s.data.text]:s.type==='record'&&s.data.transcript?[s.data.transcript]:[]).join('');
}
export class OrdinaryMotives{
 constructor(events){this.events=events;this.rt=events.rt;this.open=new Map();}
 row(b){return this.events.data.rows.find(r=>r.id===b.id&&r.revision===b.revision);}
 available(){return this.rt.cfg.controls?.chatPerspectiveEnabled===true&&this.events.enabled();}
 evidence(row,key,source,boundary){
  const J=this.rt.store.corrections;
  if(!J||J.unavailable||this.rt.continuity?.habitView?.(source.qq)?.values?.boundary==='no_followup'||
     J.blocked(key,row.summary,[source.qq])||boundary&&row.at<=boundary.at)return false;
  if(row.kind!=='concern')return true;
  if(row.reference.qq!==source.qq||!row.receipts.length)return false;
  const entries=row.receipts.map(receipt=>readTopicSource(this.rt.store.root,key,receipt,{botQQ:this.rt.store.botQQ,includeSourceVisibility:true}));
  const detail=row.summary.split('本人新进展：')[1];
  return clean(detail)&&entries.every(e=>e&&e.direction==='in'&&e.qq===source.qq&&!e.private&&!e.confidential&&!e.directTruncated&&
   e.seq>(boundary?.seq??0)&&!J.history(key,e))&&entries.some(e=>directText(e).includes(detail));
 }
 context(row,b){
  const {scope,source}=b,rt=this.rt,J=rt.store.corrections,boundary=rt.store.contextBoundary?.(scope);
  if(!source?.ref||!this.available()||!this.events.valid(row,scope,{claim:true})||row.proof!==b.proof||row.revision!==b.revision||
     b.generation!==(boundary?.generation??null)||J.revision(scope,[source.qq])!==b.correction||
     !this.evidence(row,scope,source,boundary))return 'closed';
  const original=readTopicSource(rt.store.root,scope,source,{botQQ:rt.store.botQQ,includeSourceVisibility:true});
  if(!original||original.private||original.confidential||J.history(scope,original))return 'closed';
  if(b.topic&&(!rt.continuity?.enabled('topicMemoryEnabled')||!rt.continuity?.data.scopes?.[scope]?.topics?.some(t=>t.id===b.topic&&(t.status??'active')==='active')))return 'closed';
  if(b.question&&!this.questionCurrent(b.question,scope))return 'closed';
  const tail=rt.store.recent(scope,200),m=material(this.events,row);
  if(!m||!tail.some(e=>e.id===source.id))return 'closed';
  let state='quiet';
  for(const e of tail){
   if(e.seq<=source.seq||e.direction!=='in')continue;
   if(e.channel!=='qq'||e.qq!==source.qq||isForwarded(e)||e.private||e.confidential||stopped(e)||J.history(scope,e)||
      !readTopicSource(rt.store.root,scope,sourceReceipt(scope,e),{botQQ:rt.store.botQQ})||
      !related(directText(e),m.topic)&&overlap(directText(e),m.detail)<2)return 'closed';
   state='continued';
  }
  return state;
 }
 questionCurrent(q,key){
  if(this.rt.cfg.controls?.curiosityStrength===0)return false;
  return this.rt.selfMemory?.curiosityCards(q.scope==='self'?'self':key,{videoState:this.rt.video?.data}).some(c=>
   c.id===q.id&&c.revision===q.revision&&c.pauseRevision===q.pauseRevision&&['open','material'].includes(c.status));
 }
 candidates(scope,source,query,boundary,questions=[]){
  if(!this.available()||!source?.messageId||stopped(source))return [];
  const receipt=sourceReceipt(scope,source);
  if(!receipt)return [];
  const result=[],topics=this.rt.continuity?.topicSelection(scope,{query,qq:source.qq,cutoff:source.seq,boundary})??[];
  for(const row of this.events.data.rows){
   if(row.status!=='pending'||this.open.has(row.id)||row.scope!=='self'&&row.scope!==scope||!this.events.enabled(row.kind))continue;
   const m=material(this.events,row);
   if(!m||!clean(m.topic)||!clean(m.detail)||!related(query,m.topic)&&overlap(query,m.detail)<2)continue;
   if(!this.events.valid(row,scope)||!this.evidence(row,scope,source,boundary)||
      row.ordinary&&(row.ordinary.scope!==scope||this.context(row,row.ordinary)==='closed'))continue;
   const topic=topics.find(t=>(t.status??'active')==='active'&&(t.qq===source.qq||t.participants?.includes(source.qq))&&
    related(m.topic+' '+m.detail,t.topic)&&related(query,t.topic));
   const question=questions.find(q=>['open','material'].includes(q.status)&&related(m.topic+' '+m.detail,q.topic));
   const binding={id:row.id,revision:row.revision,proof:row.proof,scope,source:receipt,generation:boundary?.generation??null,
    correction:this.rt.store.corrections.revision(scope,[source.qq]),...(topic?{topic:topic.id}:{}),
    ...(question?{question:{scope:question.scope,id:question.id,revision:question.revision,pauseRevision:question.pauseRevision}}:{})};
   if(this.context(row,binding)==='closed')continue;
   result.push({...m,text:row.summary,field:'experience',at:row.at,motive:binding});
  }
  return result;
 }
 openTurn(b,signal){
  if(!b||this.open.has(b.id)||!this.row(b))return;
  const turn={binding:b,wire:0,confirmed:0,parts:[],receipts:[],material:material(this.events,this.row(b))};
  this.open.set(b.id,turn);
  signal.addEventListener('abort',()=>this.finish(turn,'cancelled'),{once:true});
  return turn;
 }
 endRow(row,status,outcome){
  row.status=status;row.outcome=outcome;row.finishedAt=this.events.now();return this.events.save();
 }
 beforeWire(turn,segments,voiceText){
  if(!turn)return;
  const b=turn.binding,row=this.row(b);
  const matches=()=>{const body=segments.map(s=>s.type==='text'?s.data.text:s.type==='record'?voiceText??'':'').join('');
    return body&&(!turn.material||mention(body,turn.material)!=='omitted');};
  if(!row||this.open.get(b.id)!==turn)return !matches();
  const checkRow=turn.wire?{...row,status:'pending'}:row;
  if(this.context(checkRow,b)==='closed'){
   this.finish(turn,'cancelled');return !matches();
  }
  if(turn.wire===0){
   row.ordinary=b;
   if(!this.endRow(row,'interrupted','ordinary-wire-unconfirmed'))return !matches();
  }
  turn.wire++;
 }
 confirmed(turn,delivery,platformId){
  if(!turn||this.open.get(turn.binding.id)!==turn||!turn.wire||!platformId)return;
  const b=turn.binding,row=this.row(b);
  if(!row||delivery?.messageId!==String(platformId)||delivery.direction!=='out'||delivery.qq!==this.rt.store.botQQ)return;
  const proof=sourceReceipt(b.scope,delivery),stored=readTopicSource(this.rt.store.root,b.scope,proof,{botQQ:this.rt.store.botQQ});
  if(!stored||stored.direction!=='out'||stored.replyToMessageId!==turn.replyTo||turn.receipts.some(r=>r.id===proof.id))return;
  turn.confirmed++;
  // Only known text segments and actual TTS transcripts can attest to words.
  const body=deliveredWords(delivery);
  if(turn.parts.length<4){turn.parts.push(body.slice(0,1000));turn.receipts.push(proof);}
  if(row.status!=='discussed'&&this.context({...row,status:'pending'},b)!=='closed'&&mention(turn.parts.join(''),turn.material)==='mentioned'){
   row.ordinaryDelivery=proof;row.ordinaryParts=[...turn.receipts];this.endRow(row,'discussed','ordinary-confirmed');
  }
 }
 proactiveConfirmed(slot,intent,delivery,platformId){
  if(!slot?.eventMotive||!intent?.send||intent.eventId!==slot.eventMotive.id||!platformId||delivery?.messageId!==String(platformId)||
     delivery.direction!=='out'||delivery.qq!==this.rt.store.botQQ)return;
  const row=this.events.binding(slot,slot.scope)?.row;
  if(!row?.ordinary||row.ordinaryProactiveDelivery)return;
  const proof=sourceReceipt(slot.scope,delivery);
  if(!readTopicSource(this.rt.store.root,slot.scope,proof,{botQQ:this.rt.store.botQQ}))return;
  row.ordinaryProactiveAck=true;
  const m=material(this.events,row);
  if(m&&mention(deliveredWords(delivery),m)==='mentioned')row.ordinaryProactiveDelivery=proof;
  this.events.save();
 }
 finish(turn,reason){
  if(!turn||this.open.get(turn.binding.id)!==turn)return;
  this.open.delete(turn.binding.id);
  const b=turn.binding,row=this.row(b);
  if(!row||row.status==='discussed')return;
  if(!turn.wire){if(row.status==='pending')this.endRow(row,'cancelled','ordinary-'+reason);return;}
  if(turn.wire!==turn.confirmed||!turn.confirmed)return; // in-flight marker survives restart
  if(reason!=='complete'){this.endRow(row,'cancelled','ordinary-'+reason);return;}
  const m=material(this.events,row);
  if(!m||mention(turn.parts.join(''),m)!=='omitted'){this.endRow(row,'unused','ordinary-unverified');return;}
  row.status='pending';row.outcome='ordinary-omitted';delete row.finishedAt;
  if(this.context(row,b)==='closed'){this.endRow(row,'cancelled','ordinary-context-ended');return;}
  this.events.save();
 }
}
