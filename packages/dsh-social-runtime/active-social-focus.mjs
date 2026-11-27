// A topic can advance an existing group opportunity only after a verified exchange.
import {directText,hasDirectWords,isForwarded} from './inbound-content.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource,sourceReceipt,topicTerms} from './topic-sources.mjs';
import {topicStatus} from './topic-threads.mjs';

const GROUP=/^group:[1-9]\d{4,14}$/, MESSAGE=/^-?\d{1,20}$/;
const MINUTE=60000, ANCHOR_AGE=90000, ENGAGEMENT_AGE=8*MINUTE, REPLY_SPAN=5*MINUTE, RECENT_LIMIT=24;
const STOP=/(?:不想(?:再)?聊|不聊(?:这个|了|[^，。？！；]{1,24}了(?:$|[，。？！；]))|不说这个|别(?:再)?(?:说|提|聊|插话|打扰|吵)|不要(?:再)?(?:说|提|聊|插话|打扰)|你闭嘴|正在吵架|换(?:个|一个)话题|说点别的|先(?:停|到这儿|聊到这儿)|聊到这里|到此为止|let(?:'s| us) (?:stop|change the subject)|don['’]t (?:bring it up|interrupt))/iu;
const SIGNOFF=/^(?:谢谢(?:你)?|多谢|知道了|懂了|明白了|收到|先这样|thx|thanks)[\s。！!，,~～]*$/iu;
const COMMON=new Set(['这个','那个','怎么','什么','可以','的话','一下','如何','还是','现在','一些','问题','就是','觉得','一起','今天']);
const eventKinds=new Set(['life','video','concern']);
const received=row=>row?.receivedAt??row?.at;
const normal=value=>String(value??'').normalize('NFKC').toLowerCase().trim();
const available=(at,now,age)=>Number.isFinite(at)&&now>=at&&now-at<age;
const clip=(text,n)=>typeof text==='string'&&safeCorrectionText(text)?text.trim().slice(0,n):'';
const usefulTerms=text=>topicTerms(normal(text)).filter(term=>!COMMON.has(term));
const overlap=(query,terms)=>{
 const words=new Set(usefulTerms(query));
 return terms.filter(term=>words.has(term)).length;
};

function sourceReader(store,key,boundary,now){
 const seen=new Map(),corrections=store.corrections;
 return (receipt,participants=[])=>{
  if(!receipt||boundary&&(!Number.isSafeInteger(boundary.seq)||receipt.seq<=boundary.seq))return null;
  const cacheKey=JSON.stringify([receipt.id,receipt.ref]);
  if(!seen.has(cacheKey)){
   const row=readTopicSource(store.root,key,receipt,{includeSourceVisibility:true,includeCultureVisibility:true});
   seen.set(cacheKey,row);
  }
  const row=seen.get(cacheKey);
  if(!row||row.qq!==receipt.qq||row.seq!==receipt.seq||received(row)>now||row.private||row.confidential||row.voice||
     row.directTruncated||!MESSAGE.test(row.messageId)||!hasDirectWords(row)||!safeCorrectionText(directText(row))||
     (row.direction==='in'?row.qq===store.botQQ||!row.cultureSource:row.qq!==store.botQQ))return null;
  if(corrections.history(key,row,participants))return null;
  return row;
 };
}

function stopped(row){
 const line=directText(row).trim();
 return STOP.test(line)||SIGNOFF.test(line);
}

export const explicitTopicStop=row=>row?.direction==='in'&&!isForwarded(row)&&STOP.test(directText(row));

function topicChain(topic,{key,store,scope,tail,latest,read,now}){
 if(topicStatus(topic)!=='active'||!clip(topic.topic,90)||!Array.isArray(topic.anchors)||
    topic.anchors.length>4||!Number.isFinite(topic.at)||topic.at>now)return null;
 const participants=[...new Set([latest.qq,topic.qq,...(topic.participants??[])].filter(Boolean))];
 if(!store.corrections.rowAllowed(key,{...topic,text:topic.topic+' '+(topic.question??'')},participants))return null;
 const terms=usefulTerms([topic.topic,topic.question].filter(Boolean).join(' '));
 if(!terms.length||!overlap(directText(latest),terms))return null;
 const byId=new Map(tail.map(row=>[row.id,row]));
 const anchors=topic.anchors.map(id=>read(scope.sourceRefs?.[id]??sourceReceipt(key,byId.get(id)),participants))
  .filter(row=>row?.direction==='in'&&row.seq<=latest.seq);
 if(!anchors.length)return null;
 const anchorIds=new Set(anchors.map(row=>row.messageId));
 const sourceAt=row=>received(row);
 // Search recent explicit replies to a successfully journaled bot message.
 // New unrelated traffic or a stop after that reply breaks the active chain.
 for(const raw of [...tail].reverse()){
  if(raw.direction!=='in'||!raw.replyToMessageId||!available(sourceAt(raw),now,ENGAGEMENT_AGE)||!available(raw.at,now,ENGAGEMENT_AGE))continue;
  const ownRows=tail.filter(row=>row.direction==='out'&&row.messageId===raw.replyToMessageId&&row.seq<raw.seq);
  if(ownRows.length!==1)continue;
  const ack=read(sourceReceipt(key,raw),participants),own=read(sourceReceipt(key,ownRows[0]),participants);
  if(!ack||!own||!available(sourceAt(ack),now,ENGAGEMENT_AGE)||!available(ack.at,now,ENGAGEMENT_AGE)||
     ack.replyToMessageId!==own.messageId||!available(sourceAt(own),sourceAt(ack),REPLY_SPAN)||
     stopped(ack)||stopped(own)||!overlap(directText(ack),terms))continue;
  const tethered=anchorIds.has(own.replyToMessageId)||anchorIds.has(ack.messageId);
  if(!tethered&&overlap(directText(own),terms)<Math.min(2,terms.length))continue;
  const messages=new Set([...anchorIds,ack.messageId,own.messageId]);
  let linked=true;
  for(const next of tail.filter(row=>row.seq>ack.seq)){
   const row=read(sourceReceipt(key,next),participants);
   if(!row||stopped(row)){linked=false;break;}
   const direct=messages.has(row.replyToMessageId),related=overlap(directText(row),terms);
   const minimum=direct?1:Math.min(2,terms.length);
   if(row.id===latest.id?related<minimum:!direct&&related<minimum){linked=false;break;}
   messages.add(row.messageId);
  }
  if(!linked)continue;
  return{ack,own};
 }
 return null;
}

function focusHints(rt,key,topic,latest,{boundary,eventBinding}){
 const query=directText(latest),cutoff=latest.seq;
 const impression=rt.continuity.relationshipSelection?.(key,{qq:latest.qq,query,boundary,cutoff})?.find(row=>row.scene);
 const curiosity=rt.selfMemory?.relevantCuriosity?.(key,query,rt.video?.data)?.find(row=>['open','material'].includes(row.status));
 const event=eventBinding?.anchor;
 const hints={topic:clip(topic.topic,75)};
 const scene=clip(impression?.scene,20);
 const question=clip(curiosity?.question,75);
 if(scene)hints.scene=scene;
 if(question)hints.question=question;
 if(eventKinds.has(event?.eventKind)&&(event.scope===key||event.scope==='self'))hints.event=event.eventKind;
 return hints;
}

export function activeSocialFocus(rt,key,{now=Date.now(),boundary=rt?.store?.contextBoundary?.(key),eventBinding}={}){
 const store=rt?.store,continuity=rt?.continuity,scope=continuity?.data?.scopes?.[key];
 if(!GROUP.test(key??'')||!Number.isFinite(now)||!scope?.topics?.length||
    !continuity.enabled('topicMemoryEnabled')||!continuity.enabled('topicSourceRecallEnabled')||
    !store?.corrections||store.corrections.unavailable)return null;
 const tail=store.recent(key,RECENT_LIMIT).filter(row=>!boundary||row.seq>boundary.seq);
 const source=tail.at(-1);
 if(source?.direction!=='in'||!available(received(source),now,ANCHOR_AGE)||!available(source.at,now,ANCHOR_AGE))return null;
 const read=sourceReader(store,key,boundary,now);
 const latest=read(sourceReceipt(key,source),[source.qq]);
 if(!latest||!available(received(latest),now,ANCHOR_AGE)||!available(latest.at,now,ANCHOR_AGE)||
    stopped(latest)||continuity.habitView?.(latest.qq)?.values?.boundary==='no_followup')return null;
 const topics=continuity.topicSelection(key,{query:directText(latest),qq:latest.qq,cutoff:latest.seq});
 for(const topic of topics){
  const exchange=topicChain(topic,{key,store,scope,tail,latest,read,now});
  if(!exchange)continue;
  const expiresAt=Math.min(received(latest)+ANCHOR_AGE,latest.at+ANCHOR_AGE,received(exchange.ack)+ENGAGEMENT_AGE,exchange.ack.at+ENGAGEMENT_AGE);
  return{scope:key,topicId:topic.id,revision:topic.revision??0,memberId:latest.id,botId:exchange.own.id,
   engagementId:exchange.ack.id,direct:latest.id===exchange.ack.id,through:latest.seq,expiresAt,
   generation:boundary?.generation??null,hints:focusHints(rt,key,topic,latest,{boundary,eventBinding})};
 }
 return null;
}

export function socialFocusCurrent(rt,key,focus,options={}){
 if(!focus||focus.scope!==key)return false;
 const current=activeSocialFocus(rt,key,options);
 return Boolean(current&&['topicId','revision','memberId','botId','engagementId','through','expiresAt','generation']
  .every(field=>current[field]===focus[field]));
}

export function socialFocusSummary(focus){
 if(!focus)return{active:false,categories:[]};
 return{active:true,categories:['topic',...(focus.hints?.scene?['relationship']:[]),
  ...(focus.hints?.question?['curiosity']:[]),...(focus.hints?.event?['event']:[])],expiresAt:focus.expiresAt};
}
