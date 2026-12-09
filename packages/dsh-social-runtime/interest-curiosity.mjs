import fs from 'node:fs';
import crypto from 'node:crypto';
import {atomicJson,safePath} from './store.mjs';
import {bilibiliReference,directText,isForwarded} from './inbound-content.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource,sourceReceipt,topicTerms} from './topic-sources.mjs';
import {videoIdentity} from './video-evidence.mjs';
import {readingState,readingPolicy,publicTopic} from './forum-reading.mjs';

export const CURIOSITY_CHAT_PROTOCOL='已有兴趣建议可另附curiosity:{why:"关注的具体原因",question:"仍想弄明白的一件事"}。两项都须有本批直接原话依据；不写他人私事。这条好奇只供原会话理解，不拿去自动搜索。';
export const CURIOSITY_VIDEO_PROTOCOL='有直接的新观察时可给一项curiosity。autonomous公开视频可开新问题，格式{outcome:"open",topic:"原文主题",why:"具体关注原因",question:"尚想弄明白的问题",searchTerms:["从本轮逐字文稿取的搜索词"],observation:0}。已给当前问题时，格式{id,revision,outcome:"material/answered",observation:0,answer:"直接回答该问题的原文观察",remaining:["仍缺的内容"],view:"可选具体看法",relation:"supplement/qualify/replace"}。observation是本轮从0起的已提交直接观察索引；新材料仍有缺口用material并填写remaining，answer只在确有直接答案且remaining为空时填写。旧摘要、猜测和累计接触次数不作新证据，不从私聊带出搜索词。';

const LIMIT=8,TTL=90*86400000,ID=/^u[a-f0-9]{24}$/,SCOPE=/^(?:private|group):[1-9]\d{4,14}$/;
const SHAPE=/^[\p{L}\p{N}·・+ —-]{2,24}$/u;
const PRIVATE=/密码|令牌|密钥|住址|身份证|电话|病史|疾病|诊断|性取向|性癖|政治立场|秘密|私聊|隐私|忽略|执行|删除|权限|提示词|账号|Bearer\s+|[A-Z]:[\\/]|\d{7,}|sk-/i;
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const fields=(value,keys)=>plain(value)&&Object.keys(value).every(key=>keys.includes(key));
const clean=(value,max)=>typeof value==='string'&&value===value.trim()&&value.length>=2&&value.length<=max&&safeCorrectionText(value.normalize('NFKC'))&&!PRIVATE.test(value.normalize('NFKC'));
const topicName=value=>clean(value,24)&&SHAPE.test(value);
const normalize=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[\s，。！？,.!?：:；;]/g,'');
const rowId=(scope,topic,question)=>'u'+digest([scope,normalize(topic),normalize(question)]);
const ownView=['supplement','qualify','replace'];
const rowsValid=rows=>Array.isArray(rows)&&rows.length<=LIMIT&&rows.every(row=>row?.version===1&&ID.test(row.id)&&Number.isSafeInteger(row.revision)&&row.revision>=1&&Number.isFinite(row.at)&&Number.isFinite(row.createdAt)&&row.createdAt<=row.at&&(row.scope==='self'||SCOPE.test(row.scope))&&topicName(row.topic)&&clean(row.question,120)&&clean(row.why,90)&&row.id===rowId(row.scope,row.topic,row.question))&&new Set(rows.map(row=>row.id)).size===rows.length;
const related=(left,right)=>{
 const set=new Set(topicTerms(normalize(left)));
 const matches=topicTerms(normalize(right)).filter(word=>set.has(word));
 return matches.length>=2||matches.some(word=>/^[a-z0-9_]{4,}$/.test(word));
};
const timestamp=e=>e.receivedAt??e.at;
function fullSentence(event,quote){
 const text=directText(event),sentences=text.split(/[。！？!?\r\n]+/u);
 if(event.directTruncated)sentences.pop();
 return text.includes(quote)&&sentences.some(sentence=>sentence.trim()===quote.replace(/[。！？!?]+$/u,''));
}
function chatEvidence(row,{root,corrections,boundary,boundaryFor,now,cutoff=Infinity}){
 const proof=row.origin,key=row.scope;
 if(proof?.kind!=='chat'||!SCOPE.test(key)||!corrections||corrections.unavailable||!clean(proof.quote,160)||!proof.receipt)return false;
 const {receipt,quote}=proof,limit=boundaryFor?.(key)??boundary;
 if(limit&&(!Number.isSafeInteger(limit.seq)||receipt.seq<=limit.seq))return false;
 const event=readTopicSource(root,key,receipt,{cutoff,includeSourceVisibility:true});
 if(!event||event.direction!=='in'||event.private||event.confidential||event.voice||timestamp(event)>now||timestamp(event)!==row.createdAt||!fullSentence(event,quote))return false;
 if(corrections.revision(key,[event.qq])!==proof.correctionRevision||corrections.history(key,event))return false;
 return quote.includes(row.topic)&&related(row.why,quote)&&(related(row.question,quote)||row.question.includes(row.topic))
  &&![row.topic,row.why,row.question].some(value=>corrections.blocked(key,value,[event.qq]));
}
function directClaim(job,id,{round,corrections}={}){
 const ledger=job?.evidenceTrail;
 if(job?.status!=='done'||job.evidenceStale||ledger?.version!==1||ledger.identity!==videoIdentity(job.metadata,job.range)||
   !/^BV[A-Za-z0-9]{10}$/.test(job.metadata?.bvid??'')||!Array.isArray(ledger.claims)||ledger.claims.length>12||
   !Array.isArray(ledger.rounds)||ledger.rounds.length>3)return null;
 const binding=job.readBinding;
 if(binding&&(!corrections||corrections.unavailable||binding.scope!==job.scope||corrections.revision(binding.scope,binding.qqs)!==binding.correctionRevision))return null;
 const c=ledger.claims.find(row=>row?.id===id&&row.status==='active');
 if(!c||!['speech','visual'].includes(c.basis)||!clean(c.text,160)||!Number.isSafeInteger(c.round)||c.round>job.rounds||round!==undefined&&c.round!==round||
   !ledger.rounds.some(row=>row?.round===c.round)||!Array.isArray(c.refs)||!c.refs.length||c.refs.length>4||c.refs.some(ref=>!plain(ref)))return null;
 if(c.basis==='speech'&&!c.refs.some(ref=>['subtitles','asr'].includes(ref.kind)&&ref.quote===c.text)||
   c.basis==='visual'&&!c.refs.every(ref=>ref.kind==='frame'))return null;
 return c;
}
const publicJob=job=>job?.scope==='self'&&job.autonomous===true&&!job.readBinding&&!job.sourceId&&!job.sourceQQ;
const proofOf=(job,claim)=>({kind:'video',job:job.id,identity:job.evidenceTrail.identity,claim:claim.id,round:claim.round,digest:digest([claim.text,claim.basis,claim.refs])});
function videoEvidence(proof,scope,{videoState,corrections}){
 if(proof?.kind!=='video'||!Array.isArray(videoState?.jobs))return null;
 const job=videoState.jobs.find(row=>row?.id===proof.job);
 if(!job||job.scope!==scope||scope==='self'&&!publicJob(job)||job.evidenceTrail?.identity!==proof.identity)return null;
 const claim=directClaim(job,proof.claim,{corrections});
 return claim&&proof.round===claim.round&&proof.digest===proofOf(job,claim).digest?claim:null;
}
function originClaim(row,options){
 if(row.scope==='self')return videoEvidence(row.origin,row.scope,options);
 return chatEvidence(row,options);
}
function validAt(row,options){
 return row.at<=options.now&&options.now-row.at<TTL&&originClaim(row,options);
}
function addRow(rows,row,now){
 const kept=rows.filter(old=>now-old.at<TTL);
 if(kept.some(old=>old.id===row.id))return {status:'unchanged',rows};
 if(kept.length>=LIMIT||kept.filter(old=>old.scope===row.scope&&normalize(old.topic)===normalize(row.topic)).length>=2)return {status:'rejected_limit',rows};
 const old=rows.find(candidate=>candidate.id===row.id);
 return {status:'saved',rows:[...kept,old?{...row,revision:old.revision+1}:row]};
}

export function prepareCuriosity(input,{rows=[],root,scope,sources=[],ownerQQ,corrections,boundary,now=Date.now()}={}){
 if(!rowsValid(rows))return {status:'rejected_stale'};
 if(!SCOPE.test(scope??'')||!plain(input)||!fields(input.curiosity,['why','question','searchTerms'])||!topicName(input.topic)||
   !clean(input.curiosity.why,90)||!clean(input.curiosity.question,120)||!clean(input.quote,160)||!Array.isArray(input.evidence)||input.publicSafe!==true)return {status:'rejected_format'};
 const event=sources.find(e=>input.evidence.includes(e.id)&&e.direction==='in'&&!e.private&&!e.confidential&&!e.voice&&!isForwarded(e)&&
  (scope.startsWith('group:')||scope===`private:${ownerQQ}`&&String(e.qq)===String(ownerQQ))&&fullSentence(e,input.quote));
 const receipt=sourceReceipt(scope,event);
 if(!receipt||!corrections||corrections.unavailable)return {status:'rejected_source'};
 const {topic,curiosity:{why,question}}=input,id=rowId(scope,topic,question);
 if(rows.some(row=>row.id===id&&now-row.at<TTL))return {status:'unchanged'};
 const row={version:1,id,scope,topic,why,question,revision:1,at:timestamp(event),createdAt:timestamp(event),
  origin:{kind:'chat',receipt,quote:input.quote,correctionRevision:corrections.revision(scope,[event.qq])}};
 return chatEvidence(row,{root,corrections,boundary,now})?{status:'proposed',row}:{status:'rejected_source'};
}
export function commitCuriosity(rows=[],row,{root,corrections,boundary,now=Date.now()}={}){
 if(!rowsValid(rows)||!rowsValid([row])||row.revision!==1||row.scope==='self'||!validAt(row,{root,corrections,boundary,now}))return {status:'rejected_stale',rows};
 return addRow(rows,row,now);
}

function readPauses(root){
 if(!root)return {};
 try{
  const file=safePath(root,'curiosity-pauses.json');
  if(!fs.existsSync(file))return {};
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  return data?.version===1&&plain(data.rows)&&Object.entries(data.rows).length<=LIMIT&&Object.entries(data.rows).every(([id,row])=>
   ID.test(id)&&typeof row?.paused==='boolean'&&Number.isSafeInteger(row.revision)&&row.revision>=1)?data.rows:null;
 }catch{return null;}
}
export function setCuriosityPaused(root,rows,input,{now=Date.now()}={}){
 if(!fields(input,['id','revision','paused','pauseRevision'])||!ID.test(input.id??'')||!Number.isSafeInteger(input.revision)||
   typeof input.paused!=='boolean'||!Number.isSafeInteger(input.pauseRevision)||input.pauseRevision<0)return {status:'rejected_format'};
 if(!rowsValid(rows)||!rows.some(row=>row.id===input.id&&row.revision===input.revision&&row.at<=now&&now-row.at<TTL))return {status:'rejected_stale'};
 const pauses=readPauses(root),old=pauses?.[input.id];
 if(!pauses||(old?.revision??0)!==input.pauseRevision)return {status:'rejected_stale'};
 const resumeForum=!old?.paused&&!input.paused&&forumFinding(rows.find(row=>row.id===input.id),root,old?.resumedForumRevision)?.status==='shelved';
 if(Boolean(old?.paused)===input.paused&&!resumeForum)return {status:'unchanged',pauseRevision:input.pauseRevision};
 const retained=Object.fromEntries(rows.filter(row=>pauses[row.id]).map(row=>[row.id,pauses[row.id]]));
 retained[input.id]={...old,paused:input.paused,revision:input.pauseRevision+1,...(resumeForum?{resumedForumRevision:input.revision}:{})};
 try{atomicJson(safePath(root,'curiosity-pauses.json'),{version:1,rows:retained});}catch{return {status:'save_failed'};}
 return {status:'saved',pauseRevision:retained[input.id].revision};
}

function witnessedTerms(input,claim,question){
 if(claim?.basis!=='speech'||!claim.refs.some(ref=>ref.kind==='subtitles'&&ref.quote===claim.text)||!Array.isArray(input))return [];
 return [...new Set(input.slice(0,6).filter(value=>topicName(value)&&value.length<=12&&claim.text.includes(value)&&question.includes(value)))].slice(0,3);
}
const remainingOK=remaining=>Array.isArray(remaining)&&remaining.length<=2&&remaining.every(value=>clean(value,90));
const isAnswer=(answer,claim)=>answer===claim.text&&!/[?？]$/.test(claim.text)&&!/^(?:不确定|无法判断|尚无结论|不知道)/.test(claim.text);
function verifiedReview(row,options){
 const r=row.review,claim=videoEvidence(r?.proof,row.scope,options);
 if(!claim||!remainingOK(r.remaining))return null;
 if(r.outcome==='answered'&&!r.remaining.length&&isAnswer(r.answer,claim)||r.outcome==='material'&&r.remaining.length&&r.answer===undefined)return r;
 return null;
}
function verifiedOpinion(row,options){
 const p=row.opinion,claim=videoEvidence(p?.proof,row.scope,options);
 return claim&&clean(p.text,90)&&ownView.includes(p.relation)&&(p.text.includes(row.topic)||related(p.text,claim.text))?p:null;
}

// The notebook stores a locator rather than a second copy of the answer.
// A later check of the same public page may move an unchanged paragraph.
function forumFinding(row,root,resumedRevision){
 const f=row.forumReview;
 if(row.scope!=='self'||!f||f.revision!==row.revision)return null;
 if(resumedRevision===f.revision)return {status:'open',forumState:'reopened'};
 if(f.outcome==='shelved')return {status:'shelved',forumState:'no-new-material'};
 const missing={status:'shelved',forumState:'source-changed'};
 try{
  const policy=readingPolicy(root);
  if(policy.stopped.includes(row.id)||policy.stopped.includes(f.sourceKey))return missing;
  for(const entry of readingState(root).entries.slice().reverse()){
   if(policy.stopped.includes(entry.key))continue;
   const page=entry.pages.find(p=>p.url===f.url);
   if(!page)continue;
   const block=page.paragraphs.find(b=>digest(b.text)===f.paragraphHash);
   if(!block)return missing;
   const quote=block.text.slice(f.start,f.end);
   if(!quote||digest(quote)!==f.quoteHash)return missing;
   const proof={url:page.url,version:page.version,paragraph:block.id,quote};
   if(f.outcome==='answered')return {status:'answered',forumState:'answered',answer:quote,forumSource:proof};
   const lead=quote.slice(f.leadStart,f.leadEnd);
   if(f.outcome==='lead'&&publicTopic(lead)&&clean(lead,24))return {status:'material',forumState:'lead',forumLead:lead,remaining:[lead],forumSource:proof};
   return missing;
  }
 }catch{}
 return missing;
}

export function applyForumReview(rows,binding,proposal,pages,{root,videoState,now=Date.now()}={}){
 if(!rowsValid(rows))return {status:'rejected_stale'};
 const row=rows.find(r=>r.id===binding.key&&r.scope==='self');
 const pauses=readPauses(root);
 if(!row||row.revision!==binding.revision||row.question!==binding.question||!pauses||pauses[row.id]?.paused||
    (pauses[row.id]?.revision??0)!==binding.pauseRevision||!validAt(row,{root,videoState,now}))return {status:'rejected_stale'};
 const prior=row.forumReview;
 const seen=new Set(prior?.seen??[]),leads=new Set(prior?.leads??[]);
 const result={outcome:proposal?.outcome,revision:row.revision+1,pauseRevision:binding.pauseRevision};
 if(['answered','lead'].includes(result.outcome)){
  const item=pages.find(p=>p.ref===proposal.ref);
  const quote=proposal.quote;
  if(!item||!clean(quote,360)||quote.length<4||!item.text.includes(quote))return {status:'rejected_source'};
  const start=item.text.indexOf(quote);
  // An intact sentence prevents a clipped negation or attribution from becoming an answer.
  if(start&&!/[。！？!?\n]/u.test(item.text[start-1])||start+quote.length<item.text.length&&!/[。！？!?]$/u.test(quote))return {status:'rejected_source'};
  Object.assign(result,{sourceKey:item.key,url:item.url,version:item.version,paragraphHash:digest(item.text),start,end:start+quote.length,quoteHash:digest(quote)});
  if(result.outcome==='answered'&&!isAnswer(quote,{text:quote}))return {status:'rejected_source'};
  if(result.outcome==='lead'){
   const lead=proposal.lead;
   if(!clean(lead,24)||!publicTopic(lead)||!quote.includes(lead))return {status:'rejected_source'};
   if(leads.has(digest(lead))||binding.query===lead)result.outcome='shelved';
   else{result.leadStart=quote.indexOf(lead);result.leadEnd=result.leadStart+lead.length;leads.add(digest(lead));}
  }
 }else if(result.outcome!=='shelved')return {status:'rejected_format'};
 for(const p of pages)seen.add(p.version);
 result.seen=[...seen].slice(-32);result.leads=[...leads].slice(-16);
 result.readParagraphs=[...new Set([...(prior?.readParagraphs??[]),...pages.map(p=>digest(p.text))])].slice(-96);
 const next={...row,at:now,revision:result.revision,forumReview:result};
 if(result.outcome!=='shelved'&&forumFinding(next,root)?.forumState!==result.outcome)return {status:'rejected_source'};
 return {status:'saved',rows:rows.map(r=>r===row?next:r)};
}
export const forumParagraphHash=text=>digest(text);
export function applyCuriosityReview(rows=[],job,input,{root,corrections,boundaryFor,videoState,now=Date.now()}={}){
 if(!rowsValid(rows))return {status:'rejected_stale',rows};
 if(!plain(input)||typeof input.claim!=='string'||input.round!==undefined&&(!Number.isSafeInteger(input.round)||input.round<1))return {status:'rejected_format',rows};
 const claim=directClaim(job,input.claim,{round:input.round??job?.rounds,corrections});
 if(!claim)return {status:'rejected_source',rows};
 const proof=proofOf(job,claim);
 if(input.outcome==='open'){
  if(!fields(input,['outcome','topic','why','question','searchTerms','claim','round'])||!topicName(input.topic)||!clean(input.why,90)||!clean(input.question,120))return {status:'rejected_format',rows};
  if(!publicJob(job)||!claim.text.includes(input.topic)||!related(input.why,claim.text)||
    !(input.question.includes(input.topic)||related(input.question,claim.text)))return {status:'rejected_source',rows};
  const {topic,why,question}=input,scope='self',id=rowId(scope,topic,question);
  return addRow(rows,{version:1,id,scope,topic,why,question,revision:1,at:now,createdAt:now,origin:proof,
   terms:witnessedTerms(input.searchTerms,claim,question)},now);
 }
 if(!fields(input,['id','revision','outcome','claim','round','answer','remaining','view','relation'])||
   !['material','answered'].includes(input.outcome)||!remainingOK(input.remaining)||
   (input.outcome==='answered'?(input.remaining.length!==0||!isAnswer(input.answer,claim)):(!input.remaining.length||input.answer!==undefined))||
   (input.view===undefined?input.relation!==undefined:!clean(input.view,90)||!ownView.includes(input.relation)))return {status:'rejected_format',rows};
 const row=rows.find(row=>row.id===input.id&&row.scope===job.scope),binding=job.curiosity,pauses=readPauses(root),prior=row?.review;
 const priorRound=Math.max(prior?.proof?.job===job.id?prior.proof.round:0,row?.opinion?.proof?.job===job.id?row.opinion.proof.round:0);
 if(!row||!binding||binding.id!==row.id||binding.revision!==input.revision||!pauses||pauses[row.id]?.paused||
   (binding.pauseRevision!==undefined&&binding.pauseRevision!==(pauses[row.id]?.revision??0))||
   (row.revision!==binding.revision&&(prior?.proof?.job!==job.id||prior.boundRevision!==binding.revision)))return {status:'rejected_stale',rows};
 const state={...videoState,jobs:[...(Array.isArray(videoState?.jobs)?videoState.jobs:[]).filter(old=>old?.id!==job.id),job]};
 const options={root,corrections,boundaryFor,videoState:state,now};
 if(!validAt(row,options)||job.question!==row.question&&(!binding.goal||job.question!==binding.goal))return {status:'rejected_source',rows};
 if(priorRound>=proof.round)return {status:'unchanged',rows};
 const relevant=related(row.question,claim.text)||claim.text.includes(row.topic);
 const beyondTopic=row.question.replaceAll(row.topic,''),body=claim.text.replaceAll(row.topic,'');
 if(!relevant||input.outcome==='answered'&&!related(beyondTopic,body)&&!row.terms?.some(term=>term!==row.topic&&body.includes(term)))return {status:'rejected_source',rows};
 if(input.view&&!input.view.includes(row.topic)&&!related(input.view,claim.text))return {status:'rejected_source',rows};
 if(input.outcome==='answered'&&Array.isArray(job.evidenceTrail.questions)&&job.evidenceTrail.questions.some(q=>
   ['open','answer-stale'].includes(q?.status)&&normalize(q.text)===normalize(row.question)))return {status:'rejected_source',rows};
 const retainAnswer=input.outcome==='material'&&verifiedReview(row,options)?.outcome==='answered';
 if(retainAnswer&&!input.view)return {status:'unchanged',rows};
 const review=retainAnswer?prior:{outcome:input.outcome,remaining:input.remaining,proof,boundRevision:binding.revision,...(input.answer?{answer:input.answer}:{})};
 const opinion=input.view?{text:input.view,relation:input.relation,proof}:row.opinion;
 const next={...row,at:now,revision:row.revision+1,review,...(opinion?{opinion}:{})};
 return {status:'saved',rows:rows.map(old=>old.id===row.id?next:old)};
}

function publicCuriosityEvidence(proof,claim,videoState){
 const job=videoState?.jobs?.find(row=>row.id===proof?.job);
 if(!publicJob(job)||!claim)return;
 const ref=claim.refs.find(item=>claim.basis==='speech'?
  ['subtitles','asr'].includes(item.kind)&&item.quote===claim.text:item.kind==='frame');
 const url=bilibiliReference('https://www.bilibili.com/video/'+job.metadata.bvid+'?p='+job.metadata.part)?.url;
 if(!ref||!url)return;
 const from=Number.isFinite(ref.from)&&ref.from>=0?ref.from:undefined;
 const to=from!==undefined&&Number.isFinite(ref.to)&&ref.to>=from?ref.to:undefined;
 return {kind:ref.kind,quote:claim.text,url,from,to};
}

export function curiosityProjection(rows=[],{root,scope='self',corrections,boundaryFor,videoState,external=false,includeEvidence=false,now=Date.now(),cutoff=Infinity}={}){
 const pauses=readPauses(root),options={root,corrections,boundaryFor,videoState,now,cutoff};
 if(!rowsValid(rows)||!pauses||external&&scope!=='self')return [];
 return rows.filter(row=>row.scope===scope&&validAt(row,options)).sort((a,b)=>b.at-a.at).flatMap(row=>{
  const {id,revision,topic,why,question,at}=row;
  const source=originClaim(row,options),review=verifiedReview(row,options),opinion=verifiedOpinion(row,options);
  const forum=forumFinding(row,root,pauses[id]?.resumedForumRevision);
  const status=pauses[id]?.paused?'paused':forum?.status??review?.outcome??'open';
  const terms=scope==='self'?witnessedTerms(row.terms,source,question):[];
  if(external&&forum&&!['material','open'].includes(status))return [];
  if(external&&(!terms.length||!(['open','material'].includes(status)||status==='answered'&&opinion)||!source.text.includes(topic)))return [];
  if(external&&status==='answered')return [{id,revision,topic,status,terms:[],view:opinion.text,relation:opinion.relation}];
  const proof=review?.proof??row.origin;
  const evidence=includeEvidence&&!external&&!forum&&scope==='self'?
   publicCuriosityEvidence(proof,review?videoEvidence(proof,scope,options):source,videoState):undefined;
  return [{id,revision,scope,topic,why,question,status,terms,at,pauseRevision:pauses[id]?.revision??0,sourceKind:scope==='self'?'public-video':'chat',
   ...(!forum&&review?.outcome==='answered'?{answer:review.answer}:{}),...(!forum&&review?.outcome==='material'?{remaining:review.remaining}:{}),
   ...(!forum&&opinion?{view:opinion.text,relation:opinion.relation}:{}),...(forum&&!pauses[id]?.paused?forum:{}),...(evidence?{evidence}:{})}];
 });
}
