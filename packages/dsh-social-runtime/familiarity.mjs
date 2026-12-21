import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {safePath} from './store.mjs';
import {conversationPath} from './conversation-paths.mjs';
import {unavailableQQSources} from './user-collections.mjs';
import {readLocal,scopeOf,wxFile} from './weixin-ilink.mjs';
import {asksBond} from './bond.mjs';
import {roleQuery} from './effective-emotion.mjs';
import {isForwarded,directText,inboundSegments} from './inbound-content.mjs';

const DAY=86400000, day=t=>Math.floor((t+28800000)/DAY);
const qqId=/^[1-9]\d{4,14}$/, message=/^-?\d{1,24}$/;
const hash=s=>createHash('sha256').update(s).digest('hex');
const require=createRequire(import.meta.url);

// A read model only. Old turns never pass through the affection or learning writers.
export function familiarityView(times=[],{now=Date.now(),episodes=0,seen=false}={}){
  const dates=[...new Set(times.filter(t=>Number.isSafeInteger(t)&&t>0&&t<=now).map(day))].sort((a,b)=>a-b);
  const days=dates.length,span=days?dates.at(-1)-dates[0]+1:0;
  const weeks=new Set(dates.map(d=>Math.floor((d-dates[0])/7))).size;
  const recent=dates.filter(d=>day(now)-d<28).length;
  const away=days?day(now)-dates.at(-1):null;
  const stage=span>=28&&weeks>=4&&(days>=12||days>=8&&episodes>=2)?'老熟人':
    span>=7&&weeks>=2&&(days>=5||days>=3&&episodes>=1)?'熟悉':
    days>=2?'聊过几次':days?'聊过':seen?'群里见过':'记录不足';
  return {stage,days,span,weeks,recent,episodes,away};
}

function conversational(text,aliases){
  const s=String(text??'').replace(/^@你[，,\s]*/u,'').trim();
  return /[\p{L}\p{N}]/u.test(s)&&!asksBond(s,aliases)&&!roleQuery(s,aliases)&&
    !/^(?:[!/]|确认共享微信记忆|解除共享微信记忆|WX-ILINK-|\[.*\]$|消息已撤回)/u.test(s);
}

function compact(row,bot,aliases){
  if(!message.test(row?.messageId)||!row.messageId||!Number.isSafeInteger(row.at)||row.channel&&row.channel!=='qq')return;
  const {id,at,direction,qq,messageId,replyToMessageId,qqSourceAt}=row;
  const base={id,at,qq,seq:row.seq,messageId:String(messageId),reply:replyToMessageId==null?'':String(replyToMessageId),
    ...(qqSourceAt===undefined?{}:{qqSourceAt})};
  if(direction==='out'&&qq===bot){
    return {...base,direction,replyToMessageId,replySourceIds:row.replySourceIds,out:true,valid:!row.groupOpening&&!row.statusQuery&&
      !/^LV\d+（/u.test(row.text??'')&&/[\p{L}\p{N}]/u.test(String(row.text??'').replace(/\[[^\]]*\]/g,''))};
  }
  if(direction!=='in'||!qqId.test(qq)||qq===bot||row.confidential||row.private||row.raw?.self_id&&String(row.raw.self_id)!==bot)return;
  const parts=inboundSegments(row.raw?.message??[]);
  const addressed=Array.isArray(parts)&&parts.some(p=>p?.type==='at'&&String(p.data?.qq)===bot);
  return {...base,addressed,valid:!isForwarded(row)&&row.voiceRecognized!==false&&conversational(directText(row),aliases)};
}

// Keep only reduced receipt metadata. Re-read changed journal days and recheck
// withdrawal receipts even if no new chat lines were appended.
const journalCache=new Map();
function history(root,key,bot,aliases){
  const dir=safePath(conversationPath(root,key),'history');
  if(!fs.existsSync(dir))return [];
  const cacheKey=JSON.stringify([dir,bot,aliases]),cache=journalCache.get(cacheKey)??new Map();
  journalCache.delete(cacheKey);journalCache.set(cacheKey,cache);
  if(journalCache.size>24)journalCache.delete(journalCache.keys().next().value);
  const files=new Set(fs.readdirSync(dir).filter(f=>/^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort());
  for(const f of cache.keys())if(!files.has(f))cache.delete(f);
  const rows=[];
  for(const f of files){
    const file=safePath(dir,f),stat=fs.statSync(file),stamp=[stat.size,stat.mtimeMs,stat.ctimeMs].join('/');
    if(cache.get(f)?.stamp!==stamp){
      const items=[];
      for(const line of fs.readFileSync(file,'utf8').split('\n')){
        if(!line||line.length>262144)continue;
        try{const v=compact(JSON.parse(line),bot,aliases);if(v)items.push(v);}catch{}
      }
      cache.set(f,{stamp,items});
    }
    for(const v of cache.get(f).items)rows.push(v);
  }
  // Incoming messages are filed by arrival day. Platform time can cross midnight.
  return rows.sort((a,b)=>a.seq-b.seq);
}

function pairedTimes(admin,qq,aliases,binding){
  if(!admin)return [];
  let db;
  try{
    const b=readLocal(wxFile(admin,'binding.json'));
    if(!b?.enabled||b.card!=='role'||b.qq!==qq||!b.user||!b.bot||
       binding&&(binding.revision!==b.revision||scopeOf(binding)!==scopeOf(b)||binding.qq!==qq))return [];
    const name=scopeOf(b)+'.sqlite',file=wxFile(admin,name);
    if(!fs.existsSync(file))return [];
    for(const ext of ['-wal','-shm','-journal'])wxFile(admin,name+ext);
    db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:true});
    const rows=db.prepare("SELECT received,question FROM turns WHERE card=? AND state='accepted' AND question<>'' AND answer<>''");
    const times=[];
    for(const row of rows.iterate('role:'+hash(qq)))if(conversational(row.question,aliases))times.push(row.received);
    return times;
  }catch{return [];}finally{db?.close();}
}

export function relationshipHistory({root,adminRoot,botQQ,botAliases=[],continuity,boundary,now=Date.now()},key,qq,binding){
  const group=/^group:[1-9]\d{4,14}$/.test(key);
  if(!qqId.test(qq)||!qqId.test(botQQ)||!group&&key!=='private:'+qq)return familiarityView();
  try{
    const rows=history(root,key,botQQ,botAliases);
    const incoming=new Map(),outgoing=new Map(),pairs=[],check=new Set();
    for(const row of rows){
      if(row.at>now)continue;
      if(!row.out){if(row.qq===qq)incoming.set(row.messageId,row);continue;}
      const source=incoming.get(row.reply);
      outgoing.set(row.messageId,row);
      if(!row.valid||!source?.valid||row.at<source.at||row.at-source.at>=1800000)continue;
      const quoted=outgoing.get(source.reply);
      if(group&&!source.addressed&&!(quoted&&quoted.seq<source.seq&&quoted.at<=source.at))continue;
      pairs.push({source,row,quoted});check.add(source);check.add(row);if(quoted)check.add(quoted);
    }
    // Seeing one surviving message suffices for recognition. Don't run one
    // SQLite lookup per bystander message in a busy group on every turn.
    const recent=group?[...incoming.values()].slice(-16):[];
    for(const v of recent)check.add(v);
    const revoked=unavailableQQSources(root,botQQ,key,[...check]);
    const live=v=>!revoked.has(v.messageId);
    const matches=new Map(),used=new Set();
    for(const {source,row,quoted} of pairs){
      if(!live(source)||!live(row)||quoted&&!live(quoted)||used.has(row.messageId))continue;
      used.add(row.messageId);matches.set(source.messageId,source);
    }
    const times=[...matches.values()].map(v=>v.at);
    if(!group)times.push(...pairedTimes(adminRoot,qq,botAliases,binding));
    const ids=new Set([...matches.values()].map(v=>v.id)),topics=new Set(),dates=new Set();
    const stored=continuity?.data?.scopes?.[key]?.sharedExperiences??[];
    if(stored.length){
      const available=continuity.sharedExperienceOverview(key,{qq,boundary}).filter(v=>v.state==='available'&&v.result);
      for(const e of available){
        const row=stored.find(v=>v.id===e.id);
        if(row?.owner!==qq||!row.sources.some(s=>s.qq===qq&&ids.has(s.id)&&s.seq===row.fieldSeqs.result))continue;
        const names=[row.title,...row.aliases,row.topicId].filter(Boolean).map(s=>s.normalize('NFKC').toLowerCase());
        if(names.some(name=>topics.has(name))||dates.has(day(e.at)))continue;
        dates.add(day(e.at));for(const name of names)topics.add(name);
      }
    }
    return familiarityView(times,{now,episodes:dates.size,seen:recent.some(live)});
  }catch{return familiarityView();}
}
