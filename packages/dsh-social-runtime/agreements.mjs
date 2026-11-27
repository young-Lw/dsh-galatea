import {directText} from './inbound-content.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource,sourceReceipt,topicTerms} from './topic-sources.mjs';

const DAY=86400000,QQ=/^[1-9]\d{4,14}$/,SCOPE=/^(?:group|private):[1-9]\d{4,14}$/;
const KINDS=new Set(['wish','stated','mutual']);
const fields=(input,keys)=>input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).every(key=>keys.includes(key));
const textOK=(text,max)=>safeCorrectionText(text)&&text.length>0&&text.length<=max&&text.trim()===text&&
 !/[\p{Cf}\x7f`]|\[(?:CQ:|图片|语音|合并转发|卡片)/iu.test(text);
const idOK=id=>/^m[a-f0-9]{16}$/.test(id??'');
const offerOK=offer=>fields(offer,['id','quote'])&&(offer.id==='this-reply'||idOK(offer.id))&&textOK(offer.quote,160);
const sentAt=event=>event.receivedAt??event.at;
const candidate=(key,rows,id)=>sourceReceipt(key,rows.find(row=>row.id===id&&row.journalRef));
const permittedScope=(key,qq)=>SCOPE.test(key)&&QQ.test(qq)&&(key.startsWith('group:')||key===`private:${qq}`);
const conditional=/如果|有空|到时再|也许|可能|考虑一下|开玩笑|算了|暂时|看情况|再说|未必|不一定|不行|不能|不用|不想|不要|不去|不做|不打算|没打算|不准备|不会|不参加|\b(?:if|maybe|never|can.t|not)\b/i;
const yes=/^(?:好(?:的|啊|呀|哇)?|行(?:啊|呀)?|可以(?:啊|呀)?|没问题|同意|我同意|我也同意|说定了|一言为定|就这么定了?|那就这么定了?|成交|sure|agreed|okay|ok)(?=$|[\s，。！、,.!])/iu;

function explicitlyAccepts(line,text){
 const match=yes.exec(line);
 if(!match||conditional.test(line)||/[？?]|但是|不过|只是|先别/u.test(line))return false;
 const rest=line.slice(match[0].length).replace(/^[\s，。！、,.!]+|[\s，。！、,.!]+$/gu,'');
 return !rest||rest.includes(text)||/^(?:说定了|就这么定了?|一言为定|成交)$/u.test(rest);
}

function recover(ref,{root,key,qq,botQQ,now,cutoff=Infinity,boundary,corrections},direction){
 if(!ref||ref.seq>cutoff||boundary&&(!Number.isSafeInteger(boundary.seq)||ref.seq<=boundary.seq))return null;
 const event=readTopicSource(root,key,ref,{cutoff,includeSourceVisibility:true});
 if(!event||event.direction!==direction||event.qq!==(direction==='in'?qq:botQQ)||event.private||
    event.confidential||event.voice||event.directTruncated||!/^[-]?\d{1,24}$/.test(event.messageId)||
    !Number.isFinite(sentAt(event))||sentAt(event)>now||!textOK(directText(event).trim(),160)||
    corrections?.history(key,event,[qq]))return null;
 return event;
}

function checkPair(kind,text,member,own){
 if(kind==='stated'){
  const line=directText(member).trim();
  return line.includes(text)&&!conditional.test(line)&&!/[？?]/u.test(line);
 }
 if(!own||member.seq===own.seq||member.messageId===own.messageId)return false;
 const [first,second]=member.seq<own.seq?[member,own]:[own,member];
 if(second.replyToMessageId!==first.messageId||sentAt(second)<sentAt(first)||sentAt(second)-sentAt(first)>DAY)return false;
 const prior=directText(first).trim(),reply=directText(second).trim();
 if(kind==='wish')return directText(own).trim().includes(text);
 return prior.includes(text)&&!conditional.test(prior)&&explicitlyAccepts(reply,text);
}

export function agreementClosingSource(quote,actual,options){
 if(!textOK(quote,160))return null;
 for(const row of actual){
  const ref=sourceReceipt(options.key,row),member=recover(ref,options,'in');
  if(member&&directText(member).trim()===quote)return ref;
 }
 return null;
}

// A candidate only points to raw journal rows the model was actually shown.
// A draft reference is sealed later from this turn's confirmed text delivery.
export function proposeAgreement(input,{text,quote,actual,shown,...options}){
 const {key,qq,botQQ,corrections}=options;
 if(!permittedScope(key,qq)||!QQ.test(botQQ??'')||botQQ===qq||!fields(input,['kind','member','own'])||
    !KINDS.has(input.kind)||!offerOK(input.member)||input.member.id==='this-reply'||input.member.quote!==quote||
    (input.kind==='stated'?input.own!==undefined:!offerOK(input.own))||
    !textOK(text,90)||!topicTerms(text).length)return {status:'rejected_format'};
 if(!corrections||corrections.unavailable||corrections.blocked(key,text,[qq]))return {status:'rejected_stale'};
 const member=candidate(key,actual,input.member.id);
 const own=input.own?.id==='this-reply'?null:input.own?candidate(key,shown,input.own.id):undefined;
 if(!member||input.own?.id!=='this-reply'&&input.own&&!own)return {status:'rejected_source'};
 const memberEvent=recover(member,options,'in');
 if(!memberEvent||directText(memberEvent).trim()!==quote)return {status:'rejected_source'};
 const pending={kind:input.kind,text,botQQ,member,own,ownQuote:input.own?.quote,
  correctionRevision:corrections.revision(key,[qq])};
 if(input.own?.id==='this-reply'){
  if(input.kind==='mutual'&&(!quote.includes(text)||conditional.test(quote)||!explicitlyAccepts(input.own.quote,text))||
    input.kind==='wish'&&!input.own.quote.includes(text))return {status:'rejected_source'};
 }else if(!sealAgreement(pending,options))return {status:'rejected_source'};
 return {status:'awaiting_send',pending};
}

export function sealAgreement(pending,options,{confirmedReply=[]}={}){
 const {key,qq,corrections,cutoff=Infinity}=options;
 if(!corrections||corrections.unavailable||corrections.revision(key,[qq])!==pending.correctionRevision||
    corrections.blocked(key,pending.text,[qq]))return null;
 const proofOptions={...options,botQQ:pending.botQQ};
 const member=recover(pending.member,proofOptions,'in');
 if(!member)return null;
 let ownRef=pending.own,own;
 if(ownRef===null){
  // The current reply can be newer than the captured input cutoff, but only
  // from the caller's confirmed, journaled text segments of this same turn.
  for(const delivered of confirmedReply.slice(0,3)){
   if(delivered.replyToMessageId!==member.messageId||delivered.seq<=cutoff||
      directText(delivered).trim()!==pending.ownQuote)continue;
   const ref=sourceReceipt(key,delivered),event=recover(ref,{...proofOptions,cutoff:Infinity},'out');
   if(event&&directText(event).trim()===pending.ownQuote){ownRef=ref;own=event;break;}
  }
  if(!own)return null;
 }else if(ownRef)own=recover(ownRef,proofOptions,'out');
 if(ownRef&&(!own||pending.ownQuote!==undefined&&directText(own).trim()!==pending.ownQuote)||
    !checkPair(pending.kind,pending.text,member,own))return null;
 return {version:1,kind:pending.kind,botQQ:pending.botQQ,member:pending.member,...(ownRef?{own:ownRef}:{}),
  through:Math.max(member.seq,own?.seq??0),correctionRevision:pending.correctionRevision};
}

export function agreementAvailable(row,options){
 const a=row.agreement;
 return a?.version===1&&KINDS.has(a.kind)&&QQ.test(a.botQQ??'')&&a.botQQ!==row.qq&&
  permittedScope(options.key,row.qq)&&textOK(row.text,90)&&Number.isFinite(row.at)&&Number.isFinite(row.expires)&&row.expires>row.at&&
  ['open','resolved','dropped'].includes(row.status)&&Number.isSafeInteger(a.through)&&a.through>0&&
  (a.kind==='stated'?a.own===undefined:Boolean(a.own))&&Boolean(a.member)&&
  Array.isArray(row.evidence)&&row.evidence.length===1&&row.evidence[0]===a.member.id&&
  a.through===Math.max(a.member.seq,a.own?.seq??0)&&
  Boolean(sealAgreement({...a,text:row.text},{...options,qq:row.qq}));
}

export function agreementMatches(row,query,replyToId){
 if(replyToId&&(row.agreement?.member?.id===replyToId||row.agreement?.own?.id===replyToId))return true;
 if(!textOK(row.text,90))return false;
 const text=String(query??'').toLowerCase(),term=row.text.toLowerCase();
 if(text.includes(term))return true;
 const parts=topicTerms(term);
 return parts.filter(part=>text.includes(part)).length>=2;
}
