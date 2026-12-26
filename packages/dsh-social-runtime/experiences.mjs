import crypto from 'node:crypto';
import {directText,hasDirectWords,isForwarded} from './inbound-content.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource,sourceReceipt,topicTerms} from './topic-sources.mjs';

const DAY=86400000,MAX_ROWS=8,MAX_SOURCES=6;
const SCOPE=/^(private|group):[1-9]\d{4,14}$/,QQ=/^[1-9]\d{4,14}$/;
const MESSAGE=/^m[a-f0-9]{16}$/,EPISODE=/^e[a-f0-9]{24}$/,TOPIC=/^[a-f0-9]{24}$/;
const TEXT_LIMITS={title:28,cause:60,result:60,question:48};
const TRACKED_FIELDS=['result','question'];
const MODEL_KEYS=['id','topicId','anchors','aliases',...Object.keys(TEXT_LIMITS)];
const COMMON_QUERY_TERMS=new Set(('那个 这个 那件 这件 件事 后来 之后 之前 当时 上次 最后 怎么 么样 怎样 如何 什么 情况 结果 '+
  '了吗 行吗 是吗 还好 还有 还是 已经 确定 现在 真的 时候 没定 好了 好吧 然后 接着 是否 是不 不是 能不 不能 记得 '+
  'that this what where when which there then about thing event after later still happen happened').split(' '));
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const owns=(key,qq)=>QQ.test(qq??'')&&(!key.startsWith('private:')||key===`private:${qq}`);
const validText=(value,limit)=>typeof value==='string'&&value===value.trim()&&value.length>0&&value.length<=limit&&safeCorrectionText(value.normalize('NFKC'))&&hasDirectWords({text:value});
const validAliases=value=>Array.isArray(value)&&value.length<=3&&new Set(value).size===value.length&&value.every(v=>validText(v,20)&&topicTerms(v).length);
const idFor=(key,origin)=>'e'+crypto.createHash('sha256').update(`${key}:${origin}`).digest('hex').slice(0,24);
const usableRows=rows=>Array.isArray(rows)&&rows.length<=MAX_ROWS?rows:[];
const strings=row=>[...Object.keys(TEXT_LIMITS).map(k=>row[k]).filter(Boolean),...row.aliases];
const windowDays=days=>Number.isInteger(days)&&days>=1&&days<=14?days:7;
const received=event=>event.receivedAt??event.at;
const bounded=(seq,{boundary,cutoff=Infinity})=>seq<=cutoff&&(!boundary||Number.isSafeInteger(boundary.seq)&&seq>boundary.seq);
const receiptOf=(key,e)=>!isForwarded(e)&&!e?.voice&&!e?.confidential&&(!key.startsWith('group:')||!e?.private)?sourceReceipt(key,e):null;

function supportsText(event,field,text){
  const source=directText(event);
  if(!source.includes(text))return false;
  if(field!=='result')return true;
  const sentence=text.replace(/[。！？!?]+$/u,'').trim();
  const parts=source.split(/[。！？!?\r\n]+/u);
  if(event.directTruncated)parts.pop();
  return parts.some(part=>part.trim()===sentence);
}

function episodeShape(row,key){
  if(!plain(row)||row.version!==1||row.scope!==key||!SCOPE.test(key)||!owns(key,row.owner)||!EPISODE.test(row.id??'')||
     !MESSAGE.test(row.origin??'')||row.id!==idFor(key,row.origin)||!MESSAGE.test(row.latest??'')||
     !Number.isSafeInteger(row.revision)||row.revision<1||!Number.isSafeInteger(row.through)||row.through<1||
     !Number.isFinite(row.at)||!Number.isFinite(row.updatedAt)||!/^[a-f0-9]{24}$/.test(row.correctionRevision??'')||
     row.topicId!==undefined&&!TOPIC.test(row.topicId)||!validText(row.title,TEXT_LIMITS.title)||!topicTerms(row.title).length||!validAliases(row.aliases)||
     Object.entries(TEXT_LIMITS).some(([field,limit])=>row[field]!==undefined&&!validText(row[field],limit))||
     !plain(row.fieldSeqs)||Object.keys(row.fieldSeqs).some(field=>!TRACKED_FIELDS.includes(field)||!row[field])||
     TRACKED_FIELDS.some(field=>row[field]&&(!Number.isSafeInteger(row.fieldSeqs[field])||row.fieldSeqs[field]<1||row.fieldSeqs[field]>row.through))||
     !Array.isArray(row.sources)||!row.sources.length||row.sources.length>MAX_SOURCES)return false;
  const ids=row.sources.map(r=>r?.id);
  return new Set(ids).size===ids.length&&ids.includes(row.origin)&&ids.includes(row.latest)&&
    row.sources.every(r=>sourceReceipt(key,{...r,journalRef:r?.ref})&&r.seq<=row.through);
}

function recover(receipt,{root,key,corrections,...limits}){
  if(!receipt||!bounded(receipt.seq,limits)||limits.before&&receipt.ref?.file?.slice(0,10)>limits.before)return null;
  const source=readTopicSource(root,key,receipt,{cutoff:limits.cutoff,includeSourceVisibility:true});
  if(!source||source.direction!=='in'||!owns(key,source.qq)||source.voice||source.confidential||key.startsWith('group:')&&source.private||
     !hasDirectWords(source)||corrections.history(key,source))return null;
  return source;
}

function readRecord(row,options){
  const {key,corrections,now=Date.now(),retentionDays}=options;
  if(!episodeShape(row,key))return {reason:'invalid_record'};
  if(!bounded(row.through,options))return {reason:'outside_context'};
  if(row.updatedAt>now||now-row.updatedAt>=windowDays(retentionDays)*DAY)return {reason:'outside_retention'};
  const participants=[...new Set(row.sources.map(r=>r.qq))];
  if(!corrections||corrections.unavailable||corrections.revision(key,participants)!==row.correctionRevision||
     strings(row).some(text=>corrections.blocked(key,text,participants)))return {reason:'corrected_or_unavailable'};
  const sources=row.sources.map(r=>recover(r,options));
  if(sources.some(e=>!e))return {reason:'source_unavailable'};
  const origin=sources.find(e=>e.id===row.origin),latest=sources.find(e=>e.id===row.latest);
  if(origin.qq!==row.owner||latest.qq!==row.owner||origin.at!==row.at||latest.seq!==row.through||received(latest)!==row.updatedAt||
     strings(row).some(text=>!sources.some(e=>directText(e).includes(text)))||
     TRACKED_FIELDS.some(field=>row[field]&&!sources.some(e=>e.seq===row.fieldSeqs[field]&&supportsText(e,field,row[field]))))return {reason:'invalid_record'};
  return {sources,participants};
}

function readTopicState(row,{topics=[],sourceRefs={},corrections,key,now=Date.now(),retentionDays,...limits}){
  if(!row.topicId)return {};
  const topic=topics.find(t=>t?.id===row.topicId),status=topic?.status??'active';
  if(!topic||!Number.isFinite(topic.at)||topic.at>now||now-topic.at>=windowDays(retentionDays)*DAY||
     !['active','resolved','dropped'].includes(status)||!Number.isSafeInteger(topic.through)||!bounded(topic.through,limits)||
     !Array.isArray(topic.participants)||!topic.participants.includes(row.owner)||topic.participants.length>8||
     !Array.isArray(topic.anchors)||!topic.anchors.length||topic.anchors.length>4||
     !corrections.rowAllowed(key,{...topic,text:[topic.topic,topic.question,topic.result].join(' ')},topic.participants)||
     topic.anchors.some(id=>sourceRefs[id]?.id!==id||sourceRefs[id].seq>topic.through||!recover(sourceRefs[id],{...limits,key,corrections})))return {reason:'topic_unavailable'};
  return {status,topicThrough:topic.through};
}

// A model can suggest an association and assign excerpt roles. It cannot
// supply a receipt, scope, participant, occurrence time, or topic status.
export function proposeEpisode(input,options={}){
  const {rows=[],root,key,qq,actual=[],visible=[],sourceRecords=[],visibleEpisodes=[],topics=[],visibleTopics=[],corrections}=options;
  if(!plain(input)||Object.keys(input).some(k=>!MODEL_KEYS.includes(k))||!SCOPE.test(key??'')||!owns(key,qq)||
     input.id!==undefined&&!EPISODE.test(input.id)||input.topicId!==undefined&&!TOPIC.test(input.topicId)||
     Object.entries(TEXT_LIMITS).some(([field,limit])=>input[field]!==undefined&&!validText(input[field],limit))||
     input.aliases!==undefined&&!validAliases(input.aliases)||!Array.isArray(input.anchors)||!input.anchors.length||input.anchors.length>4||
     new Set(input.anchors).size!==input.anchors.length||input.anchors.some(id=>!MESSAGE.test(id)))return {status:'rejected_format'};
  if(!corrections||corrections.unavailable||usableRows(rows)!==rows||rows.some(row=>!episodeShape(row,key)))return {status:'rejected_stale'};
  const candidates=[...actual,...visible,...sourceRecords];
  const offered=new Set([...actual,...visible].map(e=>e.id));
  const receipts=input.anchors.map(id=>offered.has(id)?receiptOf(key,candidates.find(e=>e.id===id&&e.journalRef)):null);
  const optionsForSource={...options,root,key,corrections};
  const sources=receipts.map(r=>recover(r,optionsForSource));
  const currentIds=new Set(actual.filter(e=>e.qq===qq&&e.direction==='in'&&!isForwarded(e)).map(e=>e.id));
  if(sources.some(e=>!e))return {status:'rejected_source'};
  const current=sources.filter(e=>e.qq===qq&&currentIds.has(e.id));
  const latest=current.reduce((last,e)=>!last||last.seq<e.seq?e:last,null);
  if(!latest||sources.some(e=>e.seq>latest.seq))return {status:'rejected_source'};

  const overlapping=rows.filter(row=>row.sources.some(r=>input.anchors.includes(r.id)));
  const prior=input.id===undefined?overlapping[0]:rows.find(row=>row.id===input.id);
  if(overlapping.some(row=>row!==prior)||input.id!==undefined&&(!prior||!visibleEpisodes.some(v=>v.id===prior.id&&v.revision===prior.revision)))return {status:'rejected_stale'};
  if(prior&&(prior.owner!==qq||readRecord(prior,optionsForSource).reason||readTopicState(prior,optionsForSource).reason))return {status:'rejected_stale'};
  if(prior&&latest.seq<=prior.through)return {status:'unchanged'};
  if(!prior&&!input.title||input.title!==undefined&&!topicTerms(input.title).length)return {status:'rejected_format'};
  // A single message can mention two events. Automatic reuse of its anchor
  // still needs a known name in the current speaker's direct words.
  if(prior&&input.id===undefined&&!current.some(e=>[prior.title,...prior.aliases].some(name=>directText(e).includes(name))))return {status:'rejected_source'};

  const stated=strings({...input,aliases:input.aliases??[]});
  if(!stated.length||stated.some(text=>!sources.some(e=>directText(e).includes(text)))||
     !stated.some(text=>current.some(e=>directText(e).includes(text)))||
     input.result&&!sources.some(e=>supportsText(e,'result',input.result)))return {status:'rejected_source'};
  if(input.topicId!==undefined&&input.topicId!==prior?.topicId){
    const topic=topics.find(t=>t.id===input.topicId);
    if(prior?.topicId||!topic||!visibleTopics.some(t=>t.id===topic.id&&(t.revision??0)===(topic.revision??0))||
       !topic.anchors?.some(id=>input.anchors.includes(id)))return {status:'rejected_source'};
  }

  const origin=prior?.origin??latest.id,summary={},fieldSeqs={};
  for(const field of Object.keys(TEXT_LIMITS)){
    const value=input[field]??prior?.[field];
    if(value)summary[field]=value;
  }
  for(const field of TRACKED_FIELDS){
    if(!summary[field])continue;
    fieldSeqs[field]=input[field]===undefined?prior.fieldSeqs[field]
      : Math.max(...sources.filter(e=>supportsText(e,field,input[field])).map(e=>e.seq));
  }
  const aliases=[...new Set([...(input.aliases??[]),...((prior?.aliases)??[]),prior?.title])]
    .filter(alias=>alias!==summary.title&&validText(alias,20)&&topicTerms(alias).length).slice(0,3);
  const topicId=prior?.topicId??input.topicId;
  if(prior&&Object.keys(TEXT_LIMITS).every(k=>summary[k]===prior[k])&&
     aliases.length===prior.aliases.length&&aliases.every(alias=>prior.aliases.includes(alias))&&topicId===prior.topicId)return {status:'unchanged'};

  const retained=new Map(),pool=new Map([...(prior?.sources??[]),...receipts].map(r=>[r.id,r]));
  const take=receipt=>retained.set(receipt.id,receipt);
  const loaded=new Map(sources.map(e=>[e.id,e]));
  const supports=(r,text)=>{
    if(!loaded.has(r.id))loaded.set(r.id,recover(r,optionsForSource));
    return directText(loaded.get(r.id)).includes(text);
  };
  take(pool.get(origin));
  take(pool.get(latest.id));
  for(const seq of Object.values(fieldSeqs)){
    const receipt=[...pool.values()].find(r=>r.seq===seq);
    if(!receipt||!retained.has(receipt.id)&&retained.size>=MAX_SOURCES)return {status:'rejected_source'};
    take(receipt);
  }
  for(const text of [...Object.values(summary),...aliases]){
    if([...retained.values()].some(r=>supports(r,text)))continue;
    const receipt=[...pool.values()].find(r=>supports(r,text));
    if(!receipt||retained.size>=MAX_SOURCES)return {status:'rejected_source'};
    take(receipt);
  }
  for(const receipt of receipts)if(retained.size<MAX_SOURCES)take(receipt);
  const retainedSources=[...retained.values()],participants=[...new Set(retainedSources.map(r=>r.qq))];
  const record={version:1,id:idFor(key,origin),scope:key,owner:qq,origin,latest:latest.id,at:prior?.at??latest.at,
    updatedAt:received(latest),through:latest.seq,revision:(prior?.revision??0)+1,correctionRevision:corrections.revision(key,participants),
    ...summary,aliases,fieldSeqs,...(topicId?{topicId}:{}),sources:retainedSources};
  if(prior){
    if(prior.agreementId)record.agreementId=prior.agreementId;
    if(prior.confirmationId)record.confirmationId=prior.confirmationId;
    if(prior.duplicates)record.duplicates=prior.duplicates;
    if(prior.pendingOutcome&&input.result===undefined)record.pendingOutcome=true;
    const past=[...(prior.previousResults??[])];
    if(prior.result&&record.result!==prior.result){
      const old=prior.sources.find(r=>r.seq===prior.fieldSeqs.result);
      const original=old&&recover(old,optionsForSource);
      if(original)past.push({id:original.id,messageId:original.messageId});
    }
    if(past.length)record.previousResults=past.slice(-12);
  }
  if(strings(record).some(text=>corrections.blocked(key,text,participants)))return {status:'rejected_privacy'};
  if(readRecord(record,optionsForSource).reason||readTopicState(record,optionsForSource).reason)return {status:'rejected_source'};
  return {status:'proposed',candidate:{record,expectedRevision:prior?.revision??0}};
}

export function commitEpisode(rows=[],candidate,{now=Date.now(),...options}={}){
  const record=candidate?.record,prior=usableRows(rows).find(r=>r?.id===record?.id);
  const validation={...options,now};
  if(usableRows(rows)!==rows||rows.some(r=>!episodeShape(r,options.key))||
     (prior?.revision??0)!==candidate?.expectedRevision||record?.revision!==(prior?.revision??0)+1||prior&&prior.through>=record.through||
     prior&&readRecord(prior,validation).reason||readRecord(record,validation).reason||readTopicState(record,validation).reason||
     rows.some(r=>r!==prior&&r.owner===record.owner&&(
       record.agreementId&&record.agreementId===r.agreementId||
       record.confirmationId&&record.confirmationId===r.confirmationId&&record.title===r.title))||
     rows.some(r=>r!==prior&&r.sources.some(s=>record.sources.some(source=>source.id===s.id))))return {status:'rejected_stale',rows};
  const rest=rows.filter(r=>r!==prior&&now-r.updatedAt<windowDays(options.retentionDays)*DAY);
  return {status:'saved',rows:[record,...rest].sort((a,b)=>b.through-a.through).slice(0,MAX_ROWS)};
}

function relevance(row,query,words,replyToId){
  if(replyToId&&row.sources.some(r=>r.id===replyToId))return 1000;
  if(!words.length)return 0;
  const match=value=>{const indexed=new Set(topicTerms(value?.normalize('NFKC')));return words.filter(word=>indexed.has(word));};
  const names=[row.title,...row.aliases].map(text=>text.normalize('NFKC').toLowerCase());
  const nameHits=match(names.join(' '));
  if(names.some(text=>(text===query.trim()||(text.length>=3||/^[\u4e00-\u9fff]{2}$/.test(text))&&query.includes(text))&&match(text).length))return 50+nameHits.length;
  if(nameHits.length>=2||nameHits.some(word=>/^[a-z0-9_]{4,}$/.test(word)))return 20+nameHits.length;
  // An incidental phrase in one excerpt is weaker than a title or alias.
  const excerptHits=Math.max(...[row.cause,row.result,row.question].map(text=>match(text).length));
  return excerptHits>=3?excerptHits:0;
}

function projectEpisode(row,topic){
  const {title,cause,result,question,fieldSeqs}=row,{status,topicThrough=0}=topic;
  return {title,...(cause&&status!=='dropped'?{cause}:{}),...(result&&status!=='dropped'&&topicThrough<=fieldSeqs.result?{result}:{}),
    ...(question&&status!=='resolved'&&status!=='dropped'&&topicThrough<=fieldSeqs.question?{question}:{}),...(status?{status}:{})};
}

const weekday=text=>[...new Set([...String(text??'').matchAll(/(?:星期|周|礼拜)([一二三四五六日天])/gu)].map(m=>'周'+(m[1]==='天'?'日':m[1])))];

function clarification(episodes){
  const tags=episodes.map(e=>weekday(e.agreement??e.title)).map(days=>days.length===1?days[0]:'');
  return tags.length===2&&tags.every(Boolean)&&tags[0]!==tags[1]
    ?'你问的是'+tags[0]+'那场，还是'+tags[1]+'那场？':'你说的是哪一次呀？给我个时间或引用一下当时那句话吧。';
}

export function episodeFollowup(source,prior,botQQ,select){
  const text=directText(source).trim();
  if(!/^(?:我说的是|我问的是|就是|是)?(?:周|星期|礼拜)[一二三四五六日天](?:的)?(?:那|这)?(?:一)?(?:场|次)?[呀啊。！! ]*$/u.test(text))return;
  const [ask,answer]=prior.slice(-2);
  const interrupted=()=>prior.some(row=>row.direction==='out'&&row.qq===botQQ&&source.at-row.at<=900000&&
     /^你问的是周[一二三四五六日]那场，还是周[一二三四五六日]那场？$/u.test(row.text))?{unclear:true}:undefined;
  if(ask?.direction!=='in'||ask.qq!==source.qq||answer?.direction!=='out'||answer.qq!==botQQ||
     !ask.messageId||answer.replyToMessageId!==ask.messageId||ask.seq+1!==answer.seq||answer.seq+1!==source.seq||
     source.at-answer.at>900000||source.at<answer.at||isForwarded(ask)||ask.confidential||ask.private){
    // A bare weekday cannot transfer a pending question between speakers or
    // across an intervening exchange. Don't name either original occurrence.
    return interrupted();
  }
  const query=directText(ask);
  const options=select(query);
  if(options.length!==2||options[0].title!==options[1].title||answer.text!==clarification(options))return interrupted();
  return {query:weekday(text)[0]+'那场'+options[0].title+'后来怎么样了？'};
}

export function selectEpisodes(rows,{query='',replyToId,replyMessageId,redirect,agreements,qq,limit=2,onUnselected,onResolution,...options}={}){
  const cap=Math.max(0,Math.min(Number.isInteger(limit)?limit:2,2));
  if(!cap||!replyToId&&!replyMessageId&&!String(query).trim())return [];
  const normalized=String(query).slice(0,600).normalize('NFKC').toLowerCase();
  const words=topicTerms(normalized).filter(word=>!COMMON_QUERY_TERMS.has(word));
  const valid=usableRows(rows).filter(row=>episodeShape(row,options.key));
  // A reply identifies an occurrence, even if its old text is suppressed.
  // Never resolve a missing/revoked target by substituting a namesake.
  const exact=redirect!==undefined?valid.filter(row=>row.id===redirect):valid.filter(row=>
    replyToId&&(row.confirmationId===replyToId||row.sources.some(s=>s.id===replyToId))||
    replyMessageId&&(!replyToId||replyToId.startsWith('quote-'))&&row.sources.some(s=>readTopicSource(options.root,options.key,s,options)?.messageId===replyMessageId));
  const explicit=redirect!==undefined||exact.length>0;
  let candidates=(explicit?exact:valid).map(row=>({row,score:explicit?1000:relevance(row,normalized,words,replyToId)}))
    .filter(({score})=>score>0).sort((a,b)=>b.score-a.score||Number(b.row.owner===qq)-Number(a.row.owner===qq)||b.row.through-a.row.through);
  const named=candidates.some(c=>c.score>=50);
  const days=weekday(normalized);
  if(!explicit&&named){
    candidates=candidates.filter(c=>c.score>=50);
    if(days.length===1&&agreements){
      const labels=new Map(agreements().map(v=>[v.id,v.text]));
      candidates=candidates.filter(({row})=>weekday(labels.get(row.agreementId)??row.title).includes(days[0]));
    }
  }
  const selected=[];
  for(const {row} of candidates){
    const read=readRecord(row,options);
    if(read.reason)continue;
    const topic=readTopicState(row,options);
    if(topic.reason)continue;
    if(selected.length===cap){onUnselected?.('episode');break;}
    const {id,revision,at}=row;
    selected.push({id,revision,at,...projectEpisode(row,topic),
      anchors:read.sources.map(e=>e.id),participants:read.participants});
  }
  if(onResolution&&(explicit||named)){
    const same=selected.length>1&&new Set(selected.map(v=>v.title.normalize('NFKC').toLowerCase())).size===1;
    const status=!selected.length?'unavailable':same?'ambiguous':selected.length===1?'single':'separate';
    onResolution({status,explicit,day:days.length===1?days[0]:undefined});
  }
  return selected;
}

export function episodeOverview(rows,options={}){
  const {qq,key}=options;
  return usableRows(rows).filter(row=>!qq||episodeShape(row,key)&&row.sources.some(source=>source.qq===qq)).map(row=>{
    const read=readRecord(row,options),topic=read.reason?{}:readTopicState(row,options),reason=read.reason??topic.reason;
    if(reason)return {state:reason,...(episodeShape(row,key)?{id:row.id,at:row.at,sourceCount:row.sources.length}:{})};
    return {id:row.id,at:row.at,state:'available',...projectEpisode(row,topic),sourceCount:read.sources.length,participants:read.participants};
  });
}

export function episodeSourcePreview(rows,id,options){
  const row=usableRows(rows).find(item=>item?.id===id);
  if(!episodeShape(row,options.key) || options.qq && !row.sources.some(source=>source.qq===options.qq))return null;
  const read=readRecord(row,options);
  if(read.reason || readTopicState(row,options).reason)return null;
  return {title:row.title,sources:read.sources};
}

// Limit the factual answer guard to a single, short progress check. An edit,
// a request to do something or a longer conversation still follows the role.
export function episodeStatusReply(check,shown,refresh){
  if(!check)return;
  if(check.resolution.status==='unclear')return '你说的是哪件事呀？';
  const question=check.query.trim().normalize('NFKC');
  if(question.length>55||/[。!！\n]/u.test(question)||
     !/(?:怎么样|怎样|后来呢|结果呢|进展如何|结果如何|什么结果|还差多少|还差几[个块步]|[\p{L}]{0,2}(?:好|成|完|完成|结束)(?:了没|没有|没|了吗))[了呢呀啊嘛吗吧? ]*$/u.test(question))return;
  const tags=shown.map(e=>weekday(e.agreement??e.title)).map(days=>days.length===1?days[0]:'');
  const {status,explicit}=check.resolution;
  if(status==='separate')return;
  if(!explicit&&!shown.some(e=>question.includes(e.title))&&status!=='unavailable')return;
  if(/(?:提醒|帮我|语音|查一下|搜索|顺便|如果|假如|为什么|说错|改成|取消|还有件)/u.test(question))return;
  const unknown='后来的结果我这边确认不了。你还记得上次说到哪儿了吗？';
  if(!shown.length||status==='unavailable')return unknown;
  const fresh=refresh();
  if(shown.some(row=>!fresh.some(e=>e.id===row.id&&e.revision===row.revision&&e.result===row.result&&e.agreement===row.agreement)))return unknown;
  if(status==='ambiguous')return clarification(shown);
  const item=shown[0];
  if(!item.result)return unknown;
  if(!explicit&&!tags[0]&&item.revision===1)return;
  // Only verbatim, short first-party reports. No markup or delivery commands.
  const words=item.result.replace(/^(?:说错了|记错了|我说错了)[，, ]*/u,'').replace(/[。！!]+$/u,'');
  if(!/^[\p{L}\p{N}，、,《》· ]{2,56}$/u.test(words))return;
  return (tags[0]?tags[0]+'那场，':'')+'我记得最后说的是「'+words+'」。';
}
