// Optional curiosity within the existing reply/opportunity. No model or send calls here.
import fs from 'node:fs';
import {cultureExpressionMode} from './controls.mjs';
import crypto from 'node:crypto';
import {atomicJson,safePath} from './store.mjs';
import {directText,hasDirectWords,isForwarded} from './inbound-content.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource,sourceReceipt,topicTerms} from './topic-sources.mjs';

const SCOPE=/^(?:private|group):[1-9]\d{4,14}$/, HOUR=3600000, LIMIT=64;
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const turnId=proof=>'c'+hash([proof.scope,proof.receipt.id,proof.receipt.seq,proof.generation,proof.correctionRevision]);
const clamp=value=>Number.isFinite(value)?Math.min(1,Math.max(0,value)):0;
const at=row=>row?.receivedAt??row?.at;
const common=new Set(['这个','那个','什么','可以','的话','一下','还是','现在','就是','觉得','今天']);
const terms=value=>topicTerms(String(value??'').normalize('NFKC')).filter(word=>!common.has(word));
function match(query,label){
 const wanted=terms(label),present=new Set(terms(query));
 return wanted.length?clamp(wanted.filter(word=>present.has(word)).length/Math.min(6,Math.max(2,wanted.length))):0;
}
export function curiosityProbability({strength=.45,ownMatch=0,friendMatch=0,affinity=0,openCuriosityMatch=0}={}){
 return Math.min(.18,clamp(strength)*(.025+.085*clamp(ownMatch)+.06*clamp(friendMatch)*clamp(affinity)+.01*clamp(openCuriosityMatch)));
}
export function curiosityDraw(seed,id,kind){return parseInt(hash([String(seed),id,kind]).slice(0,12),16)/0x1000000000000;}
function cleanState(data){
 if(data?.version!==1||!data.scopes||Array.isArray(data.scopes)||Object.keys(data.scopes).length>LIMIT)return null;
 const scopes={};
 for(const [key,row] of Object.entries(data.scopes)){
  if(!SCOPE.test(key)||!row||!Number.isSafeInteger(row.turns)||row.turns<0||!Number.isSafeInteger(row.inviteTurn)||row.inviteTurn<0||row.inviteTurn>row.turns||!Number.isFinite(row.inviteAt)||!Number.isFinite(row.at)||!Array.isArray(row.seen)||row.seen.length>32||row.seen.some(id=>!/^c[a-f0-9]{24}$/.test(id)))return null;
  scopes[key]={turns:row.turns,inviteTurn:row.inviteTurn,inviteAt:row.inviteAt,at:row.at,seen:[...row.seen]};
 }
 return {version:1,scopes};
}

export class ConversationCuriosity{
 constructor(rt,{now=Date.now,randomSeed}={}){
  this.rt=rt;this.now=now;this.seed=String(randomSeed??rt.life?.data?.seed??'conversation-curiosity-v1');
  this.data={version:1,scopes:{}};this.prepared=new Map();this.candidates=new Map();this.bindings=new Map();this.triedSlots=new Map();this.blocked=false;this.lastSave='unchanged';
  // Candidates are deliberately process-local: restarting must not replay missed opportunities.
  try{this.file=safePath(rt.cfg.root,'self','conversation-curiosity.json');if(fs.existsSync(this.file)){if(fs.statSync(this.file).size>128*1024)throw Error('STATE_SIZE');const saved=cleanState(JSON.parse(fs.readFileSync(this.file,'utf8')));if(!saved)throw Error('STATE_SHAPE');this.data=saved;}}catch{this.blocked=true;}
 }
 strength(){const value=this.rt.cfg.controls?.curiosityStrength;return value===undefined?.45:clamp(value);}
 boundary(key,given){return this.rt.store.contextBoundary?.(key)??given??null;}
 state(key){return this.data.scopes[key]??{turns:0,inviteTurn:0,inviteAt:0,at:0,seen:[]};}
 ready(key){const state=this.state(key);return !state.inviteAt||(state.turns-state.inviteTurn>=3&&this.now()-state.inviteAt>=10*60000);}
 bounded(map,key,value){map.delete(key);map.set(key,value);while(map.size>LIMIT)map.delete(map.keys().next().value);}
 topicIds(key,id){return (this.rt.continuity?.data?.scopes?.[key]?.topics??[]).filter(topic=>topic.anchors?.includes(id)).map(topic=>topic.id).filter(id=>typeof id==='string').slice(0,9);}
 proof(key,source,boundary){return{scope:key,receipt:sourceReceipt(key,source),correctionRevision:this.rt.store.corrections.revision(key,[source.qq]),generation:boundary?.generation??null,boundarySeq:boundary?.seq??0,at:at(source),topicIds:this.topicIds(key,source.id)};}
 read(proof,key,given,{allowLaterThrough=0}={}){
  const store=this.rt.store,now=this.now(),receipt=proof?.receipt,boundary=this.boundary(key,given);
  if(!SCOPE.test(key??'')||proof?.scope!==key||!receipt||!store.corrections||store.corrections.unavailable||
     proof.generation!==(boundary?.generation??null)||proof.boundarySeq!==(boundary?.seq??0)||
     boundary&&(!Number.isSafeInteger(boundary.seq)||receipt.seq<=boundary.seq)||
     proof.correctionRevision!==store.corrections.revision(key,[receipt.qq]))return null;
  const journal=readTopicSource(store.root,key,receipt,{includeSourceVisibility:true,includeCultureVisibility:true,includeSpeech:true});
  if(!journal)return null;
  const {speechSegments,...source}=journal;
  if(source.direction!=='in'||source.qq===store.botQQ||source.private||source.confidential||source.voice||source.directTruncated||
     key.startsWith('group:')&&!source.cultureSource||
     !(speechSegments.length?speechSegments.some(text=>hasDirectWords({text})):hasDirectWords(source))||!safeCorrectionText(directText(source))||
     at(source)!==proof.at||now<at(source)||now<source.at||now-at(source)>=6*HOUR||store.corrections.history(key,source,[source.qq])||
     this.rt.continuity?.habitView?.(source.qq)?.values?.boundary==='no_followup')return null;
  const tail=store.recent(key,200);
  if(!tail.some(row=>row.id===source.id)||tail.some(row=>row.direction==='in'&&row.qq===source.qq&&row.seq>Math.max(source.seq,allowLaterThrough)))return null;
  const topics=this.rt.continuity?.data?.scopes?.[key]?.topics??[];
  const closed=topics.some(topic=>['resolved','dropped'].includes(topic.status)&&topic.anchors?.includes(source.id))||
   (proof.topicIds??[]).some(id=>!topics.some(topic=>topic.id===id&&!['resolved','dropped'].includes(topic.status)));
  return closed?null:source;
 }
 prepare(key,{sources=[],text='',relationship,boundary}={}){
  try{
   if(this.blocked||!this.strength()||!SCOPE.test(key??''))return null;
   const source=[...sources].sort((a,b)=>(b?.seq??0)-(a?.seq??0))[0];
   if(!source||source.direction!=='in'||source.private||source.confidential||source.bot||source.isBot||source.raw?.is_bot||source.raw?.sender?.is_bot||isForwarded(source))return null;
   const proof=this.proof(key,source,this.boundary(key,boundary)),actual=this.read(proof,key,boundary);
   if(!actual)return null;
   const id=turnId(proof);
   const previous=this.prepared.get(key);
   if(previous?.id===id)return previous;
   // A burst is one utterance for weighting, but a deferred anchor must make sense on its own.
   // Re-read only this batch's same-author receipts; caller-supplied text is not evidence.
   const batch=[...sources].sort((a,b)=>(a?.seq??0)-(b?.seq??0)).slice(-8).filter(row=>row?.qq===actual.qq&&row.seq<=actual.seq&&
    row.direction==='in'&&!row.private&&!row.confidential&&!row.bot&&!row.isBot&&!row.raw?.is_bot&&!row.raw?.sender?.is_bot&&!isForwarded(row))
    .map(row=>this.read(this.proof(key,row,this.boundary(key,boundary)),key,boundary,{allowLaterThrough:actual.seq})).filter(Boolean);
   const query=[...new Map(batch.map(row=>[row.id,directText(row)])).values()].join(' '),ranked=(this.rt.selfMemory?.rank?.()??[]).slice(0,32);
   const claims=this.rt.store.global.view(actual.qq,key,query).claims;
   const ownScore=value=>Math.max(0,...ranked.map(row=>match(value,row.topic)*clamp(row.weight??0)));
   const friendScore=value=>Math.max(0,...claims.map(claim=>match(value,typeof claim==='string'?claim:claim.text)));
   const curiosityScore=value=>(this.rt.selfMemory?.relevantCuriosity?.(key,value,this.rt.video?.data)??[]).some(row=>['open','material'].includes(row.status))?1:0;
   const ownMatch=ownScore(query),friendMatch=friendScore(query);
   const affinity=clamp((relationship?.total??0)/500);
   const openCuriosityMatch=curiosityScore(query);
   const probability=curiosityProbability({strength:this.strength(),ownMatch,friendMatch,affinity,openCuriosityMatch}),relevance=Math.max(ownMatch,friendMatch*affinity,openCuriosityMatch);
   const eligible=this.ready(key)&&!this.state(key).seen.includes(id),invite=eligible&&curiosityDraw(this.seed,id,'reply')<probability;
   const lastText=directText(actual),candidateRelevance=Math.max(ownScore(lastText),friendScore(lastText)*affinity,curiosityScore(lastText));
   const proposal={id,key,invite,probability,relevance,candidateRelevance,proof,source:actual,candidate:eligible&&!invite&&candidateRelevance>=.5,
    prompt:invite?'[可选的好奇] 先回应眼前的事，也可以只回答。对方想聊才顺着这句话问或展开一点，别再加一段自己的故事；求助先解决，难过先安慰，换题就放下。必要澄清照常进行。':''};
   this.bounded(this.prepared,key,proposal);return proposal;
  }catch{return null;}
 }
 save(){
  try{fs.mkdirSync(safePath(this.rt.cfg.root,'self'),{recursive:true});atomicJson(safePath(this.rt.cfg.root,'self','conversation-curiosity.json'),this.data);this.lastSave='saved';return true;}
  catch{this.lastSave='save_failed';return false;}
 }
 commit(key,proposal,{defer=true,confirmed=true,source,offered=proposal?.invite}={}){
  try{
   if(this.blocked||!confirmed||!SCOPE.test(key??''))return false;
   const prior=this.state(key);
   let id;
   if(proposal){
    if(!this.strength()||this.prepared.get(key)!==proposal||!this.read(proposal.proof,key))return false;
    id=proposal.id;
   }else{
    // Perspective still has a cooldown when curiosity is disabled. Reuse the same
    // counters and only advance them while a prior offer needs confirmed turns.
    const culture=cultureExpressionMode(this.rt.cfg.controls);
    if(!(this.rt.cfg.controls?.chatPerspectiveEnabled||culture==='respond'||culture==='initiate')||(!offered&&(!prior.inviteAt||prior.turns-prior.inviteTurn>=3)))return false;
    if(source?.channel!=='qq'||source.direction!=='in'||source.qq===this.rt.store.botQQ||source.private||source.confidential||isForwarded(source))return false;
    const proof=this.proof(key,source,this.boundary(key));
    const actual=readTopicSource(this.rt.store.root,key,proof.receipt,{includeSourceVisibility:true,botQQ:this.rt.store.botQQ});
    if(!actual||actual.direction!=='in'||actual.private||actual.confidential||actual.seq<=proof.boundarySeq||this.rt.store.corrections.history(key,actual))return false;
    id=turnId(proof);
   }
   if(prior.seen.includes(id))return false;
   const next={...prior,turns:prior.turns+1,at:this.now(),seen:[...prior.seen,id].slice(-32)};
   if(offered){next.inviteAt=this.now();next.inviteTurn=next.turns;}
   this.data.scopes[key]=next;
   for(const [old]of Object.entries(this.data.scopes).sort((a,b)=>b[1].at-a[1].at).slice(LIMIT))delete this.data.scopes[old];
   this.candidates.delete(key);
   const saved=this.save();
   if(saved&&defer&&proposal?.candidate)this.bounded(this.candidates,key,{id:proposal.id,proof:{...proposal.proof,topicIds:[...new Set([...proposal.proof.topicIds,...this.topicIds(key,proposal.source.id)])].slice(0,9)},expires:Math.min(this.now()+6*HOUR,proposal.proof.at+6*HOUR)});
   return saved;
  }catch{return false;}
 }
 binding(key,slot,{boundary}={}){
  try{
   const strength=this.strength(),candidate=this.candidates.get(key);
   if(this.blocked||!strength||!candidate||!slot||typeof slot.id!=='string'||!slot.id||slot.id.length>160)return null;
   const tried=this.triedSlots.get(key)??[];if(tried.includes(slot.id))return null;
   this.bounded(this.triedSlots,key,[...tried,slot.id].slice(-64));
   const source=this.read(candidate.proof,key,boundary);
   if(!source||this.now()>=candidate.expires){this.candidates.delete(key);return null;}
   if(!this.ready(key)||curiosityDraw(this.seed,[candidate.id,slot.id],'proactive')>=.05*strength)return null;
   this.candidates.delete(key);
   const binding={id:'b'+hash([candidate.id,slot.id]),key,source,proof:candidate.proof,expires:candidate.expires,
    hint:'此前有兴趣继续了解的本会话话题；现在仍合适才接续，可以展开而不必追问。对方未回复不代表欠一个回答。'};
   this.bounded(this.bindings,key,binding);return binding;
  }catch{return null;}
 }
 valid(binding,key){try{return !this.blocked&&this.strength()>0&&this.bindings.get(key)===binding&&binding.key===key&&this.now()<binding.expires&&Boolean(this.read(binding.proof,key));}catch{return false;}}
}
