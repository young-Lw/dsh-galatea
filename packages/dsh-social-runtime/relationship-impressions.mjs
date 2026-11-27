import crypto from 'node:crypto';
import {directText,hasDirectWords,isForwarded} from './inbound-content.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource,sourceReceipt,topicTerms} from './topic-sources.mjs';

export const RELATIONSHIP_PROTOCOL='relationship是可选的当前发言人相处印象，只改变这段对话怎么聊。格式{basis:"explicit/observed/inference",text:"完整本人原话≤90字",anchors:["可见本人消息ID"],scene:"可选有原话依据的短场景≤20字",days:7,id:"可选已展示的待更新ID",episodeId:"可选已展示的同会话经历ID",action:"可选clear"}。本人明确相处偏好用explicit，有新期限才填1–30天；观察需两条相隔一小时的相关本人发言，当下推测不保存。修正同一条已展示印象时沿用其id并引用本批新原话；撤回用explicit和clear。经历只补背景，不能当新证据。保留原话的否定和条件，原明确边界优先。印象不代表事实、身份、授权、公开许可或好感变动。';

const HOUR=3600000,DAY=24*HOUR,MAX_PER_PERSON=3,MAX_PER_SCOPE=24;
const SCOPE=/^(group|private):[1-9]\d{4,14}$/,QQ=/^[1-9]\d{4,14}$/;
const MESSAGE=/^m[a-f0-9]{16}$/,RECORD=/^r[a-f0-9]{24}$/,EPISODE=/^e[a-f0-9]{24}$/;
const PROPOSAL_KEYS=new Set(['basis','text','anchors','scene','days','id','episodeId','action']);
const COMMON=new Set('这个 那个 一下 一点 时候 的时 因为 所以 可以 有点 没有 感觉 喜欢 想要 我想 我更 还是 能不 能否 这样 那样 请你 帮我 告诉 还是 平时 这次 今天 最近 以后 that this with will like please'.split(' '));
const plain=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
const owns=(key,qq)=>SCOPE.test(key??'')&&QQ.test(qq??'')&&(!key.startsWith('private:')||key===`private:${qq}`);
const validDays=value=>Number.isInteger(value)&&value>=1&&value<=30;
const validText=(value,limit)=>typeof value==='string'&&value===value.trim()&&value.length>=2&&value.length<=limit&&
 /[\p{L}\p{N}]/u.test(value)&&safeCorrectionText(value.normalize('NFKC'))&&
 !/\[(?:CQ:|合并转发|卡片|图片|表情|语音|视频|文件)/i.test(value)&&hasDirectWords({text:value});
const sourceAt=event=>event.receivedAt??event.at;
const idFor=(key,qq,origin)=>'r'+crypto.createHash('sha256').update(`${key}:${qq}:${origin}`).digest('hex').slice(0,24);
const normalized=value=>String(value??'').normalize('NFKC').toLowerCase();
const terms=value=>topicTerms(normalized(value)).filter(word=>!COMMON.has(word));
const sameScene=(a,b)=>!a.scene||!b.scene||normalized(a.scene)===normalized(b.scene);
const newest=(a,b)=>b.at-a.at||b.through-a.through;
const duplicateContent=(a,b,now)=>a.qq===b.qq&&a.state==='active'&&b.state==='active'&&a.expires>now&&
 a.correctionRevision===b.correctionRevision&&a.basis===b.basis&&normalized(a.text)===normalized(b.text)&&
 normalized(a.scene)===normalized(b.scene);

function fullSentence(event,text){
 const raw=directText(event),parts=raw.split(/[。！？!?\r\n]+/u),quote=text.replace(/[。！？!?]+$/u,'').trim();
 if(event.directTruncated)parts.pop();
 return raw.includes(text)&&parts.some(part=>part.trim()===quote);
}

function related(left,right){
 const words=new Set(terms(left)),hits=terms(right).filter(term=>words.has(term));
 return hits.length>=2||hits.some(term=>/^[a-z0-9_]{5,}$/.test(term));
}

function rowShape(row,key){
 return plain(row)&&row.version===1&&row.scope===key&&owns(key,row.qq)&&MESSAGE.test(row.origin??'')&&
 RECORD.test(row.id??'')&&row.id===idFor(key,row.qq,row.origin)&&Number.isSafeInteger(row.revision)&&row.revision>=1&&
 ['explicit','observed'].includes(row.basis)&&['active','cleared'].includes(row.state)&&
 (row.state!=='cleared'||row.basis==='explicit')&&validText(row.text,90)&&
 (row.scene===undefined||validText(row.scene,20)&&terms(row.scene).length>0)&&
 (row.episodeId===undefined||EPISODE.test(row.episodeId))&&
 Number.isFinite(row.at)&&validDays(row.days)&&Number.isFinite(row.expires)&&row.expires>row.at&&row.expires<=row.at+row.days*DAY&&
 Number.isSafeInteger(row.through)&&row.through>0&&/^[a-f0-9]{24}$/.test(row.correctionRevision??'')&&
 Array.isArray(row.sources)&&row.sources.length===(row.basis==='observed'?2:1)&&
 new Set(row.sources.map(ref=>ref?.id)).size===row.sources.length&&
 row.sources.every(ref=>ref?.qq===row.qq&&ref.seq<=row.through&&sourceReceipt(key,{...ref,journalRef:ref.ref}))&&
 Math.max(...row.sources.map(ref=>ref.seq))===row.through;
}

function recover(ref,{root,key,qq,corrections,cutoff=Infinity,boundary}){
 if(!ref||ref.qq!==qq||ref.seq>cutoff||boundary&&(!Number.isSafeInteger(boundary.seq)||ref.seq<=boundary.seq))return null;
 const e=readTopicSource(root,key,ref,{cutoff,includeSourceVisibility:true});
 return e&&e.qq===qq&&e.direction==='in'&&!e.private&&!e.confidential&&!e.voice&&hasDirectWords(e)&&
  !corrections.history(key,e)?e:null;
}

function checkSources(row,options){
 const {key,qq,corrections}=options;
 if(!corrections||corrections.unavailable||corrections.revision(key,[qq])!==row.correctionRevision||
    corrections.blocked(key,row.text,[qq])||row.scene&&corrections.blocked(key,row.scene,[qq]))return false;
 const sources=row.sources.map(ref=>recover(ref,options));
 if(sources.some(e=>!e||sourceAt(e)>row.at))return false;
 const latest=sources.find(e=>e.seq===row.through);
 if(sourceAt(latest)!==row.at||!fullSentence(latest,row.text)||row.scene&&!sources.some(e=>directText(e).includes(row.scene)))return false;
 if(row.basis==='explicit')return true;
 const earlier=sources.find(e=>e!==latest),gap=row.at-sourceAt(earlier);
 return gap>=HOUR&&gap<=30*DAY&&(!earlier.messageId||earlier.messageId!==latest.messageId)&&
  (fullSentence(earlier,row.text)||related(row.text,directText(earlier)));
}

function linkedEpisode(episodes,id,qq){
 return id&&episodes?.find(e=>e?.id===id&&(e.state===undefined||e.state==='available')&&
  e.participants?.includes(qq)&&Number.isFinite(e.at)&&validText(e.title,28));
}

function rowStatus(row,options){
 if(row.at>options.now||!checkSources(row,options))return 'unavailable';
 if(row.state==='cleared')return 'cleared';
 if(row.expires<=options.now)return 'expired';
 if(row.basis==='observed'&&!options.observed)return 'paused';
 return 'active';
}

function validRows(rows,key){
 return Array.isArray(rows)&&rows.length<=MAX_PER_SCOPE&&rows.every(row=>rowShape(row,key))&&new Set(rows.map(row=>row.id)).size===rows.length;
}

export function proposeRelationship(input,options={}){
 const {rows=[],key,qq,actual=[],visible=[],visibleImpressions=[],visibleEpisodes=[],corrections,now=Date.now(),defaultDays=7,observed=true}=options;
 if(!plain(input)||Object.keys(input).some(key=>!PROPOSAL_KEYS.has(key))||!owns(key,qq)||
    !['explicit','observed','inference'].includes(input.basis))return {status:'rejected_format'};
 if(input.basis==='inference')return {status:'ignored_uncertain'};
 if(input.basis==='observed'&&!observed)return {status:'ignored_disabled'};
 if(!validText(input.text,90)||input.scene!==undefined&&(!validText(input.scene,20)||!terms(input.scene).length)||
    input.days!==undefined&&!validDays(input.days)||input.id!==undefined&&!RECORD.test(input.id)||
    input.episodeId!==undefined&&!EPISODE.test(input.episodeId)||input.action!==undefined&&
    (input.action!=='clear'||input.basis!=='explicit'||!input.id||input.episodeId!==undefined)||
    !Array.isArray(input.anchors)||input.anchors.length!==(input.basis==='observed'?2:1)||
    new Set(input.anchors).size!==input.anchors.length||input.anchors.some(id=>!MESSAGE.test(id)))return {status:'rejected_format'};
 if(!validRows(rows,key)||!corrections||corrections.unavailable)return {status:'rejected_stale'};
 const prior=input.id===undefined?undefined:rows.find(row=>row.id===input.id&&row.qq===qq);
 if(input.id!==undefined&&(!prior||prior.state==='cleared'||!visibleImpressions.some(row=>row.id===prior.id&&row.revision===prior.revision)||
    prior.basis==='explicit'&&input.basis!=='explicit'))return {status:'rejected_stale'};
 if(input.episodeId&&!linkedEpisode(visibleEpisodes,input.episodeId,qq))return {status:'rejected_source'};

 const offered=[...actual,...visible],current=new Set(actual.filter(e=>e.qq===qq&&e.direction==='in'&&!isForwarded(e)).map(e=>e.id));
 const sources=input.anchors.map(id=>sourceReceipt(key,offered.find(event=>event.id===id&&event.journalRef)));
 const latest=sources.reduce((best,ref)=>ref&&(!best||ref.seq>best.seq)?ref:best,null);
 if(sources.some(ref=>!ref)||!current.has(latest?.id))return {status:'rejected_source'};
 if(prior&&latest.seq<=prior.through)return {status:'unchanged'};
 const event=recover(latest,options);
 if(!event||sourceAt(event)>now)return {status:'rejected_source'};
 const state=input.action==='clear'?'cleared':'active',at=sourceAt(event),origin=prior?.origin??latest.id;
 const scene=state==='active'?(input.scene??prior?.scene):undefined;
 const days=input.days??prior?.days??(validDays(defaultDays)?defaultDays:7);
 const expires=prior&&input.days===undefined?prior.expires:at+days*DAY;
 const episodeId=state==='active'?(input.episodeId??prior?.episodeId):undefined;
 const record={version:1,id:idFor(key,qq,origin),scope:key,qq,origin,basis:input.basis,state,text:input.text,at,
  days,expires,through:latest.seq,revision:(prior?.revision??0)+1,correctionRevision:corrections.revision(key,[qq]),
  ...(scene?{scene}:{}),...(episodeId?{episodeId}:{}),sources};
 if(record.expires<=now)return {status:'rejected_stale'};
 if(!checkSources(record,options))return {status:'rejected_source'};
 if(rows.some(row=>row!==prior&&duplicateContent(row,record,now))||
    prior&&state===prior.state&&record.basis===prior.basis&&record.text===prior.text&&scene===prior.scene&&episodeId===prior.episodeId)return {status:'unchanged'};
 return {status:'proposed',candidate:{record,expectedRevision:prior?.revision??0}};
}

export function commitRelationship(rows=[],candidate,options={}){
 const {key,now=Date.now(),observed=true,episodes}=options,record=candidate?.record;
 if(!validRows(rows,key)||!rowShape(record,key))return {status:'rejected_stale',rows};
 const {qq}=record,prior=rows.find(row=>row.id===record.id);
 if((prior?.revision??0)!==candidate.expectedRevision||record.revision!==(prior?.revision??0)+1||
    prior&&(prior.qq!==qq||prior.state==='cleared'||prior.through>=record.through||prior.basis==='explicit'&&record.basis!=='explicit')||
    record.at>now||record.expires<=now||!checkSources(record,{...options,qq}))return {status:'rejected_stale',rows};
 if(!observed&&record.basis==='observed')return {status:'ignored_disabled',rows};
 if(rows.some(row=>row!==prior&&(row.qq===qq&&row.through===record.through||duplicateContent(row,record,now))))return {status:'unchanged',rows};
 const next={...record};
 if(!linkedEpisode(episodes,next.episodeId,qq))delete next.episodeId;
 const recent=rows.filter(row=>row!==prior&&now-row.at<30*DAY);
 if(prior)return {status:'saved',rows:[next,...recent].sort(newest)};
 const keep=row=>row.state==='active'&&row.expires>now?(row.basis==='explicit'?2:1):0;
 const retentionOrder=(a,b)=>keep(b)-keep(a)||newest(a,b);
 const byOwner=[next,...recent.filter(row=>row.qq===qq)].sort(retentionOrder).slice(0,MAX_PER_PERSON);
 const selected=[...byOwner,...recent.filter(row=>row.qq!==qq)].sort(retentionOrder).slice(0,MAX_PER_SCOPE);
 return selected.includes(next)?{status:'saved',rows:selected.sort(newest)}:{status:'rejected_limit',rows};
}

function projection(row){
 const {id,revision,basis,text,scene,at,expires}=row;
 return {id,revision,basis,text,...(scene?{scene}:{}),at,expires};
}

export function selectRelationshipImpressions(rows=[],options={}){
 const {key,qq,query='',replyToId,episodes,onUnselected,now=Date.now(),observed=true}=options;
 if(!owns(key,qq)||!validRows(rows,key))return [];
 const comparable={...options,now,observed},value=normalized(query).slice(0,600),matched=[];
 let active=0;
 for(const row of rows){
  if(row.qq!==qq||rowStatus(row,comparable)!=='active')continue;
  active++;
  const episode=linkedEpisode(episodes,row.episodeId,qq),scene=normalized(row.scene);
  const focus=Boolean(replyToId&&row.sources.some(ref=>ref.id===replyToId)||episode||scene&&
   (value.includes(scene)||related(scene,value)));
  if(row.scene&&!focus)continue;
  matched.push({row,episode,focus});
 }
 const explicit=matched.filter(({row})=>row.basis==='explicit');
 const chosen=matched.filter(({row})=>row.basis==='explicit'||!explicit.some(entry=>sameScene(entry.row,row)))
  .sort((a,b)=>Number(b.row.basis==='explicit')-Number(a.row.basis==='explicit')||Number(b.focus)-Number(a.focus)||newest(a.row,b.row))
  .slice(0,2).map(({row,episode})=>({...projection(row),...(episode?{episodeId:episode.id}:{})}));
 if(chosen.length<active)onUnselected?.('relationship');
 return chosen;
}

export function relationshipImpressionOverview(rows=[],options={}){
 const {key,qq,episodes,now=Date.now(),observed=true}=options;
 if(!owns(key,qq)||!Array.isArray(rows)||rows.length>MAX_PER_SCOPE)return [];
 return rows.filter(row=>rowShape(row,key)&&row.qq===qq).sort(newest).slice(0,MAX_PER_PERSON).map(row=>{
  const status=rowStatus(row,{...options,now,observed}),sourceCount=row.sources.length;
  if(status!=='active')return {id:row.id,revision:row.revision,basis:row.basis,at:row.at,expires:row.expires,sourceCount,status};
  const episode=linkedEpisode(episodes,row.episodeId,qq);
  return {...projection(row),sourceCount,status,...(episode?{experience:{id:episode.id,title:episode.title,at:episode.at}}:{})};
 });
}
