import fs from 'node:fs';
import {atomicJson} from './store.mjs';
import {sourceReceipt,readTopicSource} from './topic-sources.mjs';
import {mentionsCultureTerm} from './culture-readings.mjs';
import {directText,isForwarded,inboundSegments} from './inbound-content.mjs';

const validTerm=term=>typeof term==='string'&&term.length<=20&&mentionsCultureTerm(term,term);
const stopRequest=/^(?:请|麻烦)?(?:你)?(?:以后)?(?:别|不要)(?:再|这么|这样)?(?:这么|这样)?(?:说|讲|用|叫我)(?:了)?[。！!呀啦吧\s]*$/u;
const namedStop=/^(?:请|麻烦)?(?:你)?(?:以后)?(?:别|不要)(?:再)?(?:说|用|叫我|玩)(?:这个梗)?[「“"]([\p{L}][\p{L}\p{N}_·-]{1,19})[」”"](?:这个梗|了)?[。！!呀啦吧\s]*$/u;
const simpleStop=/^(?:请|麻烦)?(?:你)?(?:以后)?(?:别|不要)(?:再)?(?:说|用|叫我|玩)([\p{L}][\p{L}\p{N}_·-]{1,19}?)(?:这个梗|了)?[。！!\s]*$/u;
const receiptId=value=>/^-?\d{1,20}$/.test(String(value??''));

function preferences(store,key){
  const file=store.file(key,'culture-expression-stops.json');
  try{
    if(fs.statSync(file).size>192*1024)throw Error('culture stops size');
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if(data.version!==1||data.scope!==key||!Array.isArray(data.rows)||data.rows.length>128||
       !data.rows.every(r=>validTerm(r.term)&&sourceReceipt(key,{...r.source,journalRef:r.source?.ref})))throw Error('culture stops shape');
    return data.rows;
  }catch(e){if(e.code==='ENOENT')return [];throw e;}
}
export function stoppedCultureTerms(store,key){
  try{return preferences(store,key).map(r=>r.term);}catch{return null;}
}

// Split messages can form a single reply. Follow only adjacent bubbles that
// were confirmed for exactly the same incoming message. An explicit quote
// points to one bubble and never searches its neighbours.
function objectionSource(rows,target,event,store){
  if(event.replyToMessageId||!target.replyToMessageId)return target;
  const group=[];
  for(let i=rows.indexOf(target);i>=0;i--){
    const row=rows[i];
    if(row.direction!=='out'||row.qq!==store.botQQ||!receiptId(row.messageId)||row.replyToMessageId!==target.replyToMessageId)break;
    if(row.cultureTerm)group.push(row);
  }
  return new Set(group.map(r=>r.cultureTerm)).size===1?group[0]:null;
}

// A deictic objection must refer to an actual, acknowledged expression in this
// conversation. A suggested phrase in a prompt or another person's quote cannot bind it.
export function captureCultureStop(store,key,event,{enabled=false}={}){
  if(!event||event.channel!=='qq'||event.direction!=='in'||event.private||event.confidential||isForwarded(event))return;
  const parts=inboundSegments(event.raw?.message??event.raw?.raw_message);
  if(parts.some(s=>!['text','at','reply'].includes(s.type)||s.type==='at'&&String(s.data?.qq)!==store.botQQ))return;
  const text=parts.filter(s=>s.type==='text').map(s=>s.data?.text??'').join('').trim();
  const named=namedStop.exec(text)?.[1],plain=simpleStop.exec(text)?.[1];
  if(!stopRequest.test(text)&&!named&&!plain)return;
  const rows=store.recent(key,200),prev=rows.filter(e=>e.seq<event.seq).at(-1);
  const target=event.replyToMessageId?rows.findLast(e=>e.seq<event.seq&&e.messageId===event.replyToMessageId):prev;
  const delivered=target?.direction==='out'&&target.qq===store.botQQ&&receiptId(target.messageId);
  if(event.replyToMessageId&&!delivered)return;
  const paired=delivered&&rows.some(e=>e.direction==='in'&&e.messageId===target.replyToMessageId&&e.qq===event.qq);
  const directed=key.startsWith('private:')||parts.some(p=>p.type==='at')||delivered&&(event.replyToMessageId||paired);
  if(!directed)return;
  const recent=delivered&&event.at>=target.at&&event.at-target.at<=10*60000;
  const explicit=Boolean(named||plain&&!stopRequest.test(text));
  const referred=!explicit&&delivered&&(event.replyToMessageId||recent&&paired)?objectionSource(rows,target,event,store):target;
  const term=explicit?(named??plain):((event.replyToMessageId||recent&&paired)&&referred?.cultureTerm);
  if(!validTerm(term)||!enabled&&!referred?.cultureTerm)return;
  if(!named&&explicit&&!(delivered&&mentionsCultureTerm(target.text,term)))return;
  const source=sourceReceipt(key,event);
  const options={includeSourceVisibility:true,includeCultureUse:true,botQQ:store.botQQ};
  const incoming=readTopicSource(store.root,key,source,{...options,includeSpeech:true});
  if(!incoming||incoming.private||incoming.confidential||incoming.directTruncated||!incoming.speechSegments.length||
     incoming.speechSegments.join('').trim()!==text||store.corrections?.history(key,incoming))return;
  if(!named){
    const original=readTopicSource(store.root,key,sourceReceipt(key,referred),options);
    if(!original||original.messageId!==referred.messageId||(!explicit&&original.cultureTerm!==term)||!mentionsCultureTerm(original.text,term))return;
  }
  try{
    const rows=preferences(store,key);
    if(rows.some(r=>r.term.normalize('NFKC').toLowerCase()===term.normalize('NFKC').toLowerCase()))return 'present';
    if(rows.length>=128)return 'full';
    atomicJson(store.file(key,'culture-expression-stops.json'),{version:1,scope:key,rows:[...rows,{term,source}]});
    return 'saved';
  }catch{return 'unavailable';}
}

export function cultureTermInDelivery(material,segments,voice){
  if(!material||!['respond','initiate'].includes(material.level))return;
  const body=segments.map(s=>s.type==='text'?s.data?.text:s.type==='record'?voice:'').join('');
  if(mentionsCultureTerm(body,material.term))return material.term;
}

// Check only registered expressions. A question asking about the word can be
// answered in ordinary language, including naming the headword while explaining it.
export function cultureConflicts(store,key,turn,text){
  if(!text)return [];
  const stopped=stoppedCultureTerms(store,key);
  const term=turn?.cultureGuard?.term;
  const blocked=(stopped??[]).filter(t=>mentionsCultureTerm(text,t));
  if(!term||!mentionsCultureTerm(text,term)||blocked.some(t=>mentionsCultureTerm(term,t)))return blocked;
  if(stopped===null)return [...blocked,term];
  if(turn.cultureMaterial&&turn.cultureStillCurrent?.()) {
    if(turn.cultureMaterial.level!=='understand')return blocked;
    if(mentionsCultureTerm(directText(turn.source),term)&&
       /什么意思|什么(?:梗|意思)|啥意思|是啥|怎么理解|怎么解释|指什么|是什么意思|为啥.{0,10}叫|为什么.{0,10}叫/u.test(directText(turn.source))&&
       /意思|是指|指的?是|是说|指代|说法|形容|通常|这里|那篇帖|玩笑|不确定|可能|没把握/u.test(text))return blocked;
  }
  return [...blocked,term];
}

export function respectCultureBoundary(store,key,turn,text){
  const conflicts=cultureConflicts(store,key,turn,text);
  if(!conflicts.length)return text;
  // Keep independent sentences of the requested answer. Never substitute a
  // guessed definition or generate a second model reply to hide an error.
  const parts=text.match(/[^。！？!?\n]+[。！？!?]*|\n+/gu)??[];
  return parts.filter(s=>!conflicts.some(term=>mentionsCultureTerm(s,term))).join('').trim()||'这句我没找到合适的说法';
}
