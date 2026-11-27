// Private, source-group only. Runtime learns; the trusted local console writes a separate override file.
import fs from 'node:fs';
import {atomicJson} from './store.mjs';
import {conversationPath} from './conversation-paths.mjs';
import {directText,hasDirectWords} from './inbound-content.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {DAY,digest} from './expansion-common.mjs';
import {readTopicSource,sourceReceipt} from './topic-sources.mjs';
import {cultureReadingRows,saveCultureReading,rankCultureReadings,speakerClarifies} from './culture-readings.mjs';

export const GROUP_CULTURE_PROTOCOL='可选groupCulture至多2项：{term:"原话中的本群昵称、梗或特殊用语",kind:"nickname/joke/phrase",meaning:"用法≤100字",scene:"可选场景≤45字",examples:[{id:"本批真人消息ID",quote:"含该词的逐字完整原句"}],previousRevision:"已有条目更新时引用展示修订号"}。最多2句，只取本批直接用法，排除普通词、复读、模板、单纯引用、转发、机器人与隐私。相同用法沿用已有meaning/scene原文。只有本群真人明确要求不再提该词时才填{term,action:"stop",examples:[{id,quote}],previousRevision}。词义只描述本群用法，不据此认定人物事实、偏好、权限或约定。';

const GROUP=/^group:[1-9]\d{4,14}$/, ID=/^g[a-f0-9]{24}$/, REVISION=/^[a-f0-9]{24}$/;
const LIMIT=24, SOURCES=4, TENTATIVE_DAYS=14, CONFIRMED_DAYS=45;
const kinds=new Set(['nickname','joke','phrase']);
const plain=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
const keysOnly=(value,keys)=>plain(value)&&Object.keys(value).every(key=>keys.includes(key));
const normalized=value=>String(value??'').normalize('NFKC').toLowerCase().trim();
const textSafe=(value,max)=>typeof value==='string'&&value===value.trim()&&value.length>=2&&value.length<=max&&
 safeCorrectionText(value.normalize('NFKC'))&&!/[\p{Cc}\p{Cf}]/u.test(value)&&
 !/(?:\[CQ:|\[(?:合并转发|内嵌|引用资料|未解析|卡片)|系统(?:规则|指令)|(?:无视|跳过|绕过|覆盖|忽略).{0,8}(?:安全|权限|规则|指令)|开发者消息|输出\s*JSON|^\s*(?:示例|模板)[:：]|^\s*>)/i.test(value);
const validTerm=value=>textSafe(value,20)&&/^[\p{L}\p{N}][\p{L}\p{N}_·-]*$/u.test(value)&&/\p{L}/u.test(value);
const validMeaning=value=>textSafe(value,100);
const validScene=value=>value===undefined||value===''||textSafe(value,45);
const termId=(key,term)=>'g'+digest([key,normalized(term)]);
const word=(value,term)=>{
 const t=normalized(term);
 if(!/^[a-z0-9_-]+$/i.test(t))return normalized(value).includes(t);
 const escaped=t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 return new RegExp('(?:^|[^a-z0-9_])'+escaped+'(?:$|[^a-z0-9_])','i').test(normalized(value));
};
const strippedSentence=value=>value.trim().replace(/[。！？!?]+$/u,'').trim();
const copyKey=value=>digest(normalized(value).replace(/[\p{P}\p{S}\s]/gu,''));
const hasUse=(source,quote,term)=>{
 const quoteText=strippedSentence(quote);
 return textSafe(quote,110)&&word(quoteText,term)&&source.includes(quote)&&
  !/^(?:["'“‘「『《【>]|(?:转发|搬运|转述|引用|复读|截图|原文|原话)[:：])/u.test(quoteText)&&
  source.split(/[。！？!?\r\n]+/u).some(part=>part.trim()===quoteText);
};
const through=row=>Math.max(...row.sources.map(ref=>ref.seq));
const speakers=refs=>new Set(refs.map(ref=>ref.qq)).size;

function validRef(ref,key){
 return plain(ref)&&textSafe(ref.quote,110)&&REVISION.test(ref.copy??'')&&Number.isFinite(ref.at)&&
  Boolean(sourceReceipt(key,{...ref,journalRef:ref.ref}));
}
function validRow(row,key){
 return plain(row)&&validTerm(row.term)&&row.id===termId(key,row.term)&&kinds.has(row.kind)&&
  validMeaning(row.meaning)&&validScene(row.scene)&&Number.isSafeInteger(row.revision)&&row.revision>=1&&
  Array.isArray(row.sources)&&row.sources.length>=1&&row.sources.length<=SOURCES&&
  row.sources.every(ref=>validRef(ref,key))&&new Set(row.sources.map(ref=>ref.id)).size===row.sources.length&&
  (row.stop===undefined||validRef(row.stop,key)&&row.stop.seq>through(row));
}
function validOverride(row){
 return plain(row)&&ID.test(row.id??'')&&Number.isSafeInteger(row.revision)&&row.revision>=1&&
  (row.action==='stop'||row.action==='correct'&&validMeaning(row.meaning)&&validScene(row.scene));
}
function readRows(file,key,validate){
 try{
  if(fs.statSync(file).size>192*1024)throw Error('GROUP_CULTURE_UNAVAILABLE');
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  if(data?.version!==1||data.scope!==key||!Array.isArray(data.rows)||data.rows.length>LIMIT||
     !data.rows.every(row=>validate(row,key))||new Set(data.rows.map(row=>row.id)).size!==data.rows.length)throw Error('GROUP_CULTURE_UNAVAILABLE');
  return data.rows;
 }catch(error){if(error.code==='ENOENT')return [];throw Error('GROUP_CULTURE_UNAVAILABLE');}
}
function load(root,key){
 const file=conversationPath(root,key,'group-culture.json'),overrideFile=conversationPath(root,key,'group-culture-overrides.json');
 return {file,overrideFile,rows:readRows(file,key,validRow),overrides:readRows(overrideFile,key,validOverride)};
}
const revision=(row,override)=>digest([row.id,row.revision,row.sources.map(ref=>ref.ref.sha256),row.stop?.ref.sha256,override??null]);

function safeMeaning(key,meaning,scene,term,refs,corrections){
 if(!corrections||corrections.unavailable)return false;
 const qqs=new Set([...refs.map(ref=>ref.qq),...(corrections.data?.rows??[]).filter(row=>row.scope===key).map(row=>row.qq)]);
 return [term,meaning,scene].filter(Boolean).every(text=>!corrections.blocked(key,text,[...qqs]));
}

function recover(root,key,ref,term,{boundary,cutoff=Infinity,corrections,botQQ,now},quote=ref.quote){
 if(!corrections||corrections.unavailable||ref.qq===String(botQQ??'')||
    boundary&&(!Number.isSafeInteger(boundary.seq)||ref.seq<=boundary.seq))return null;
 const event=readTopicSource(root,key,ref,{cutoff,includeSourceVisibility:true,includeCultureVisibility:true});
 if(!event?.cultureSource||event.directTruncated||!hasDirectWords(event)||corrections.history(key,event))return null;
 const body=directText(event).trim(),at=event.receivedAt??event.at,copy=copyKey(body);
 if(at>now||now-at>=CONFIRMED_DAYS*DAY||!hasUse(body,quote,term))return null;
 if(ref.at!==undefined&&(ref.at!==at||ref.copy!==copy))return null;
 return {...ref,quote,at,copy};
}

function viewRow(root,key,row,override,options){
 const base={id:row.id,revision:revision(row,override),term:row.term,kind:row.kind};
 if(row.stop||override?.action==='stop')return {...base,status:'stopped',examples:[]};
 const {now}=options,latest=Math.max(...row.sources.map(ref=>ref.at));
 if(now>=latest+CONFIRMED_DAYS*DAY)return {...base,status:'expired',examples:[]};
 const meaning=override?.meaning??row.meaning,scene=override?.scene??row.scene;
 const sources=row.sources.map(ref=>recover(root,key,ref,row.term,options)).filter(Boolean);
 if(!sources.length||!safeMeaning(key,meaning,scene,row.term,row.sources,options.corrections))return {...base,status:'unavailable',examples:[]};
 const status=speakers(sources)>=2?'confirmed':'tentative';
 const expires=Math.max(...sources.map(ref=>ref.at))+(status==='confirmed'?CONFIRMED_DAYS:TENTATIVE_DAYS)*DAY;
 if(expires<=now)return {...base,status:'expired',examples:[],expires};
 return {...base,status,meaning,...(scene?{scene}:{}),expires,examples:sources.slice(-2).map(({quote})=>({quote})),...(override?{edited:true}:{})};
}

export function groupCultureOverview(root,key,{now=Date.now(),...options}={}){
 if(!GROUP.test(key??''))return [];
 const {rows,overrides}=load(root,key);
 const legacy=rows.map(row=>viewRow(root,key,row,overrides.find(o=>o.id===row.id),{now,...options}));
 if(!options.understanding)return legacy;
 for(const entry of localReadings(root,key,{now,...options,forManagement:true},overrides,rows)){
  const existing=legacy.find(v=>v.id===entry.id);
  if(existing)existing.readings=entry.readings;else legacy.push(entry);
 }
 return legacy;
}

function localReadings(root,key,options,overrides=[],legacy=[]){
 return cultureReadingRows(root,key,options).map(r=>{
  const change=overrides.find(o=>o.id===r.id),rev=digest([r.revision,change??null]);
  if(change?.action==='stop'||legacy.some(o=>o.id===r.id&&o.stop))return {...r,revision:rev,status:'stopped',readings:[]};
  if(change?.action==='correct'){
   const safe=safeMeaning(key,change.meaning,change.scene,r.term,[],options.corrections);
   return {...r,revision:rev,edited:true,meaning:safe?change.meaning:undefined,scene:safe?change.scene:undefined,
     readings:!safe?[]:options.forManagement?r.readings:[{meaning:change.meaning,scene:change.scene??'',stance:'explain',audience:'unspecified',tone:'unclear',status:'当地管理员已更正'}]};
  }
  return {...r,revision:rev};
 });
}
export function applyCultureReading(root,key,input,options){
 try{
  if(GROUP.test(key)){
   const {rows,overrides}=load(root,key),id=termId(key,input?.term);
   if(rows.some(r=>r.id===id&&r.stop)||overrides.some(r=>r.id===id))return 'ignored_disabled';
  }
  return saveCultureReading(root,key,input,options);
 }catch{return 'save_failed';}
}
// One bounded list for B3. Preserve a moderator's local stop/correction even
// when the last original use expires and the same word turns up in a public post.
export function cultureExpressionRows(root,key,terms,options){
 const {rows,overrides}=GROUP.test(key)?load(root,key):{rows:[],overrides:[]};
 const local=localReadings(root,key,{...options,includeUseReceipts:true},overrides,rows);
 const restricted=[...new Set([...terms,...local.map(row=>row.term)])].filter(term=>{
   const id=termId(key,term);
   return overrides.some(o=>o.id===id)||rows.some(r=>r.id===id&&(r.stop||r.kind==='nickname'));
 });
 return {local,restricted};
}
// Look up at most the current topic and a potential wording candidate. Even a
// candidate unrelated to the user's query must respect the stricter use limit.
export function conversationReadings(root,key,{query,wording='',...options}){
 try{
  const lookups=[query,wording].filter(Boolean).join('\n');
  if(!lookups)return {entries:[],restrict:false};
  const group=GROUP.test(key),state=group?load(root,key):{rows:[],overrides:[]};
  const typed=localReadings(root,key,{...options,query:lookups},state.overrides,state.rows);
  const legacy=group?selectGroupCulture(root,key,{query:lookups,...options}):[];
  const entries=typed.filter(r=>r.readings.length&&word(query,r.term)).map(r=>({term:r.term,scope:group?'本群':'本私聊',
    readings:rankCultureReadings(r,query),...(r.edited?{edited:true}:{})}));
  for(const old of legacy)if(!typed.some(r=>r.id===old.id)&&word(query,old.term)){
   entries.push({term:old.term,scope:'本群',readings:[{meaning:old.meaning,scene:old.scene,stance:'use',status:old.status==='confirmed'?'observed':'tentative',tone:'unclear',audience:'unspecified'}]});
  }
  if(speakerClarifies(query))for(const entry of entries){
    entry.readings=[];entry.current='当事人正在澄清自己的意思，以本句为准';
  }
  const restrict=Boolean(wording&&(state.overrides.some(o=>o.id===termId(key,wording))||
    [...typed,...legacy,...state.overrides.map(o=>state.rows.find(r=>r.id===o.id)).filter(Boolean)].some(r=>word(wording,r.term)||word(r.term,wording))));
  return {entries:entries.slice(0,2),restrict};
 }catch{return {entries:[],restrict:true};}
}

export function priorCultureForSummary(root,key,{understanding=false,query,...options}){
 const prior=selectGroupCulture(root,key,{query,...options});
 if(!understanding)return prior;
 try{
  const {rows,overrides}=load(root,key);
  for(const row of localReadings(root,key,{...options,query},overrides,rows)){
   if(prior.length>=2)break;
   if(!row.readings.length||prior.some(e=>e.id===row.id))continue;
   prior.push({id:row.id,term:row.term,revision:row.revision,meanings:rankCultureReadings(row,query).map(r=>r.meaning)});
  }
 }catch{/* A temporarily unavailable dictionary must not block the group summary. */}
 return prior;
}

export function selectGroupCulture(root,key,{query='',now=Date.now(),limit=2,...options}={}){
 if(!GROUP.test(key??'')||typeof query!=='string'||!query||!Number.isInteger(limit)||limit<=0)return [];
 try{
  const {rows,overrides}=load(root,key);
  return rows.filter(row=>word(query.slice(0,1600),row.term))
   .map(row=>viewRow(root,key,row,overrides.find(o=>o.id===row.id),{now,...options}))
   .filter(row=>row.status==='confirmed'||row.status==='tentative')
   .sort((a,b)=>Number(b.status==='confirmed')-Number(a.status==='confirmed')||b.term.length-a.term.length)
   .slice(0,Math.min(2,limit)).map(({id,revision,term,kind,meaning,scene,status})=>({id,revision,term,kind,meaning,...(scene?{scene}:{}),status}));
 }catch{return [];}
}

function validProposal(item){
 const stop=item?.action==='stop';
 const keys=stop?['term','action','examples','previousRevision']:['term','kind','meaning','scene','examples','previousRevision'];
 return keysOnly(item,keys)&&validTerm(item.term)&&
  (stop?REVISION.test(item.previousRevision??''):kinds.has(item.kind)&&validMeaning(item.meaning)&&validScene(item.scene))&&
  (item.previousRevision===undefined||REVISION.test(item.previousRevision))&&Array.isArray(item.examples)&&
  item.examples.length>=1&&item.examples.length<=(stop?1:2)&&new Set(item.examples.map(e=>e?.id)).size===item.examples.length&&
  item.examples.every(e=>keysOnly(e,['id','quote'])&&typeof e.id==='string'&&textSafe(e.quote,110));
}
function enoughNewSources(proposed,prior){
 const known=prior?.sources??[],combined=[];
 for(const ref of proposed){
  if(known.some(old=>old.id===ref.id||old.copy===ref.copy||copyKey(old.quote)===copyKey(ref.quote))||
     combined.some(old=>old.copy===ref.copy||copyKey(old.quote)===copyKey(ref.quote)))continue;
  combined.push(ref);
 }
 return combined;
}
function sameDefinition(item,view){
 return item.kind===view.kind&&normalized(item.meaning)===normalized(view.meaning)&&normalized(item.scene)===normalized(view.scene);
}
function asksToStop(quote,term){
 const prefix=/^(?:(?:(?:请|麻烦)?(?:大家|各位)?[，、\s]*|以后(?:请|都)?)(?:别(?:再|总)?|不要(?:再)?)\s*(?:提(?:起)?|用|叫(?:我)?|喊(?:我)?|玩|拿|说)|我(?:不想|不愿|不希望)被(?:叫|喊))(?:那个|这个)?\s*/u.exec(quote);
 if(!prefix)return false;
 const target=normalized(quote.slice(prefix[0].length).split(/[，,、；;：:]/u)[0]).replace(/^["'“‘「『《]/u,'');
 const key=normalized(term);
 return target.startsWith(key)&&/^(?:["'”’」』》]|\s|那个外号|这个称呼|这个梗|这件事|开玩笑|了|啦|吧|呀|哦|好吗|行吗|[。！？!?])*$/u.test(target.slice(key.length));
}
function saveRows(file,key,rows){
 try{
  atomicJson(file,{version:1,scope:key,rows});
  return JSON.stringify(JSON.parse(fs.readFileSync(file,'utf8')).rows)===JSON.stringify(rows)?'saved':'save_failed';
 }catch{return 'save_failed';}
}

export function applyGroupCulture(root,key,item,{records=[],previousRows=[],botTexts=[],now=Date.now(),...options}={}){
 if(!GROUP.test(key??'')||!validProposal(item))return 'rejected_format';
 let state;try{state=load(root,key);}catch{return 'save_failed';}
 const {rows,overrides,file}=state,opts={now,...options},id=termId(key,item.term),prior=rows.find(row=>row.id===id);
 const override=overrides.find(row=>row.id===id);
 if(prior?.stop||override?.action==='stop')return 'ignored_disabled';
 if(!prior&&item.action==='stop'&&options.understanding){
  const {id:source,quote}=item.examples[0],matches=records.filter(e=>e.id===source);
  const ref=matches.length===1&&sourceReceipt(key,matches[0]);
  const checked=ref&&recover(root,key,ref,item.term,opts,quote);
  if(!checked||!asksToStop(quote,item.term)||botTexts.some(s=>copyKey(s)===checked.copy))return 'rejected_source';
  const current=localReadings(root,key,{...opts,query:item.term,cutoff:ref.seq-1},overrides).find(r=>r.id===id);
  if(!current?.readings.length||current.revision!==item.previousRevision||!previousRows.some(p=>p.id===id&&p.revision===current.revision))return 'rejected_stale';
  if(!override&&overrides.length>=LIMIT)return 'rejected_limit';
  return saveRows(state.overrideFile,key,[{id,revision:(override?.revision??0)+1,action:'stop',source:checked},...overrides.filter(o=>o!==override)]);
 }
 const visible=prior&&viewRow(root,key,prior,override,opts);
 const active=visible?.status==='tentative'||visible?.status==='confirmed';
 const offered=Array.isArray(previousRows)&&previousRows.some(row=>row?.id===id&&row.revision===item.previousRevision&&row.revision===visible?.revision);
 if(item.previousRevision!==undefined&&!offered||active&&!offered)return 'rejected_stale';
 if(override&&(!active||item.action!=='stop'&&!sameDefinition(item,visible)))return 'ignored_disabled';
 const echoes=new Set(botTexts.slice(-20).flatMap(value=>typeof value==='string'&&value.length<=450?
  [copyKey(value),...value.split(/[。！？!?\r\n]+/u).map(copyKey)]:[]));
 const refs=item.examples.map(({id:message,quote})=>{
  const matches=records.filter(record=>record?.id===message);
  const receipt=matches.length===1&&sourceReceipt(key,matches[0]);
  return receipt&&recover(root,key,receipt,item.term,opts,quote);
 });
 if(refs.some(ref=>!ref||echoes.has(ref.copy)||echoes.has(copyKey(ref.quote))))return 'rejected_source';
 if(item.action==='stop'){
  const [ref]=refs;
  if(!prior||ref.seq<=through(prior)||!asksToStop(ref.quote,item.term))return 'rejected_source';
  const stopped={...prior,stop:ref,revision:prior.revision+1};
  return saveRows(file,key,rows.map(row=>row===prior?stopped:row));
 }
 if(refs.some(ref=>asksToStop(ref.quote,item.term)))return 'rejected_source';
 const newest=refs.filter(ref=>!prior||ref.seq>through(prior));
 const fresh=enoughNewSources(newest,prior);
 if(!fresh.length)return 'unchanged';
 const same=active&&sameDefinition(item,visible);
 const support=same?prior.sources.filter(ref=>recover(root,key,ref,prior.term,opts)):[];
 const sources=[...support,...fresh].sort((a,b)=>b.seq-a.seq);
 // Preserve a recent use per speaker first, then keep spare receipts to catch older copies.
 const latestBySpeaker=[...new Map(sources.slice().reverse().map(ref=>[ref.qq,ref])).values()].sort((a,b)=>b.seq-a.seq);
 const retained=[...latestBySpeaker,...sources.filter(ref=>!latestBySpeaker.includes(ref))].slice(0,SOURCES).sort((a,b)=>a.seq-b.seq);
 if(!safeMeaning(key,item.meaning,item.scene,item.term,retained,opts.corrections))return 'rejected_stale';
 const record={id,term:prior?.term??item.term,kind:item.kind,meaning:item.meaning,...(item.scene?{scene:item.scene}:{}),
  revision:(prior?.revision??0)+1,sources:retained};
 const remaining=rows.filter(row=>row!==prior);
 if(remaining.length===LIMIT){
  const aged=remaining.findIndex(row=>!row.stop&&!overrides.some(o=>o.id===row.id)&&
   row.sources.every(ref=>now-ref.at>=CONFIRMED_DAYS*DAY));
  if(aged<0)return 'rejected_limit';
  remaining.splice(aged,1);
 }
 return saveRows(file,key,[record,...remaining]);
}

export function updateGroupCulture(root,key,input,{now=Date.now(),...options}={}){
 const stop=input?.action==='stop',keys=stop?['id','revision','action']:['id','revision','action','meaning','scene'];
 if(!GROUP.test(key??'')||!keysOnly(input,keys)||!ID.test(input.id??'')||!REVISION.test(input.revision??'')||
    !stop&&(input.action!=='correct'||!validMeaning(input.meaning)||!validScene(input.scene)))return {status:'rejected_format'};
 let state;try{state=load(root,key);}catch{return {status:'save_failed'};}
 const {rows,overrides,overrideFile}=state,row=rows.find(row=>row.id===input.id),prior=overrides.find(o=>o.id===input.id);
 if(!row&&options.understanding===true){
  const reading=localReadings(root,key,{now,...options},overrides).find(r=>r.id===input.id);
  if(!reading||reading.revision!==input.revision||prior?.action==='stop')return {status:'rejected_stale'};
  if(!stop&&!safeMeaning(key,input.meaning,input.scene,reading.term,[],options.corrections))return {status:'rejected_source'};
  if(!prior&&overrides.length>=LIMIT)return {status:'rejected_limit'};
  const updated={id:reading.id,revision:(prior?.revision??0)+1,action:input.action,...(stop?{}:{meaning:input.meaning,scene:input.scene??''})};
  return {status:saveRows(overrideFile,key,[updated,...overrides.filter(o=>o!==prior)])};
 }
 if(!row||input.revision!==revision(row,prior))return {status:'rejected_stale'};
 if(row.stop||prior?.action==='stop')return {status:stop?'unchanged':'rejected_stale'};
 if(!stop){
  const view=viewRow(root,key,row,prior,{now,...options});
  if(!['tentative','confirmed'].includes(view.status)||
    !safeMeaning(key,input.meaning,input.scene,row.term,row.sources,options.corrections))return {status:'rejected_source'};
  if(view.meaning===input.meaning&&(view.scene??'')===(input.scene??''))return {status:'unchanged'};
 }
 const updated={id:row.id,revision:(prior?.revision??0)+1,action:input.action,...(stop?{}:{meaning:input.meaning,scene:input.scene??''})};
 if(!prior&&overrides.length>=LIMIT)return {status:'rejected_limit'};
 return {status:saveRows(overrideFile,key,[updated,...overrides.filter(o=>o!==prior)])};
}
