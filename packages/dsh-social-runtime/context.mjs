import fs from 'node:fs';
import crypto from 'node:crypto';
import {atomicJson} from './store.mjs';
import {recentSummary} from './discussion-context.mjs';
import {trimDiscussion} from './discussion-threads.mjs';
import {directText,isForwarded} from './inbound-content.mjs';
import {episodeFollowup} from './experiences.mjs';
import {selectGroupCulture,conversationReadings} from './group-culture.mjs';
import {mentionsCultureTerm} from './culture-readings.mjs';
import {unavailableQQSources} from './user-collections.mjs';
import {groupAcquaintance} from './group-acquaintance.mjs';
export function learningContextFields(v){const out=[];for(const[field,key]of Object.entries({focus:'topics',concern:'concerns',habit:'habits',feeling:'feelings',opinion:'opinions',experience:'experiences',patterns:'recentExpression'})){const val=v?.[key];if(Array.isArray(val)?val.length:val&&Object.values(val).some(x=>x!==undefined&&x!==null))out.push(field);}if(v?.topics?.some(t=>t.discussion?.length))out.push('discussion');if(v?.recentDelivery?.length&&!out.includes('patterns'))out.push('patterns');return out;}
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,20);
// The end often contains the actual correction, attribution or question.
// Mark the gap explicitly so the two excerpts never read like one sentence.
function historyExcerpt(text,limit){
  if(text.length<=limit)return text;
  const gap='〔中段省略〕',left=Math.ceil((limit-gap.length)/2);
  const right=text.length-(limit-gap.length-left);
  // An astral code point just before a cut extends one unit across it.
  const headEnd=text.codePointAt(left-1)>0xffff?left-1:left;
  const tailStart=text.codePointAt(right-1)>0xffff?right+1:right;
  return text.slice(0,headEnd)+gap+text.slice(tailStart);
}
// For local opinion recall, an explicit continuation can name its subjects
// through nearby human messages. Bot replies only connect those turns.
function localMaterialQuery(query,source,targets,tail,automatic){
  if(!source||source.private||source.confidential||isForwarded(source))return '';
  const own=e=>e.channel==='qq'&&e.direction==='in'&&e.qq===source.qq&&!e.private&&!e.confidential&&!isForwarded(e);
  const subjects=targets.filter(e=>own(e)&&automatic(e)).map(directText);
  if(!subjects.length&&query.length<=32&&/(?:继续|接着|接上|聊回|说回).{0,5}(?:刚才|前面|之前|这些|那些|这个|那个|这件|那件)/u.test(query)){
    const adjacent=tail.filter(e=>e.seq<source.seq).slice(-8).reverse();
    for(const e of adjacent){
      const age=(source.receivedAt??source.at)-(e.receivedAt??e.at);
      if(!automatic(e)||e.channel!=='qq'||e.private||e.confidential||isForwarded(e)||age<0||age>180000)break;
      if(e.direction==='out')continue;
      if(!own(e))break;
      subjects.push(directText(e));
      if(subjects.length===3)break;
    }
  }
  return [query,...subjects].join('\n');
}
export function loadDelivery(store,key,sessionId){
  const file=store.file(key,'context-delivery.json');
  const value=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
  return value?.version===1&&value.sessionId===sessionId?value:{version:1,sessionId,seq:0,memoryHash:'',turnsSinceMemory:0};
}
// Prefer the local append order. QQ timestamps can be skewed and recovered
// quotes do not always have a journal sequence.
export function automaticHistoryRow(row,boundary){
  if(!boundary)return true;
  if(Number.isSafeInteger(row?.seq))return row.seq>boundary.seq;
  return Number.isFinite(row?.at) && row.at>boundary.at;
}
// A short status question can inherit an immediately preceding, answered question.
// Walk journal order, including unavailable rows as barriers. Only re-read live evidence.
export function forumFollowup(query,source,recent,admitted,readAnswer,botQQ){
  if(source?.quote||source?.replyToMessageId||!admitted(source)||
    !/^(?:那|那么|所以|那就)?(?:现在|目前|后来|然后)(?:呢|怎么样了?|如何了?|怎样了?)?[啊呀嘛吗？?！!。\s]*$/u.test(query.trim()))return null;
  const now=source.receivedAt??source.at;
  let turns=0,replies=[];
  for(const row of recent.filter(e=>e.seq<source.seq).reverse()){
    const age=now-(row.receivedAt??row.at);
    if(!(age>=0&&age<=180000)||!admitted(row)||row.channel!=='qq'||row.private||row.confidential||isForwarded(row))break;
    if(row.direction==='out'&&row.qq===botQQ){replies.push(row);continue;}
    if(row.direction!=='in'||row.qq!==source.qq||!row.messageId||!replies.length||
      !replies.every(r=>String(r.replyToMessageId)===String(row.messageId)))break;
    const record=readAnswer(directText(row));
    if(record)return turns===0?{record,hint:'这句续问承接刚回答的原问题。按本轮仍可核对的依据更新回答。'}
      :{hint:'中间已经聊了另一件事，这句没有点明指哪件。先简短问清对方指什么。'};
    if(++turns>=2)break;
    replies=[];
  }
  return null;
}
export function prepareContext(store,key,{source,sources,query='',checkpoint,maxChars,continuity,speechHabits,cultureUnderstanding=false,selectCulture,eventSources=[],curiosity=[],linkedAccount,readForumFollowup,selectPerspective,selectExpression,includeSelfMaterials=!selectPerspective,includeEpisodes=true,boundary=store.contextBoundary?.(key),timeZone='Asia/Hong_Kong',keepHistory=()=>true}={}){
  maxChars??=key.startsWith('group:')?4800:3600;
  const recent=store.recent(key,200);
  const revoked=unavailableQQSources(store.root,store.botQQ,key,[...recent,...(sources??[]),source,...recent.map(e=>e.quote),...(sources??[]).map(e=>e.quote),source?.quote,...eventSources]);
  const priorFilter=keepHistory, currentResult=continuity?.episodeHistoryFilter?.(key)??(()=>true);
  keepHistory=row=>!revoked.has(String(row.messageId))&&currentResult(row)&&priorFilter(row);
  const tail=recent.filter(e=>currentResult(e)&&!revoked.has(String(e.messageId))),byMessageId=new Map(tail.filter(e=>e.messageId).map(e=>[e.messageId,e]));
  const currentSources=sources?.length?sources:source?[source]:[],currentIds=new Set(currentSources.map(e=>e.id));
  const targetFor=e=>{
    const target=(e?.replyToMessageId?byMessageId.get(e.replyToMessageId):null)??(e?.quote?{...e.quote,id:'quote-'+e.id}:null);
    return target&&keepHistory(target)?target:null;
  };
  const targets=currentSources.map(targetFor).filter(Boolean),target=targetFor(source),cutoff=Math.max(0,...currentSources.map(e=>e.seq??0));
  const targetIds=new Set(targets.map(e=>e.id));
  // Only locally captured messages in this group can nominate a person. Neither a
  // rendered nickname nor the author claimed inside a forward identifies one.
  const mentioned=new Map(),referencedQQ=new Set();
  if(key.startsWith('group:')&&source?.direction==='in'){
    const local=new Map(tail.filter(e=>currentIds.has(e.id)&&e.direction==='in'&&e.channel==='qq'&&keepHistory(e)).map(e=>[e.id,e]));
    for(const e of [...currentSources].reverse()){
      const row=local.get(e.id);
      if(!row||row.qq!==e.qq)continue;
      if(row.mentions?.length){
        mentioned.set(row.id,row.mentions);
        for(const qq of row.mentions)referencedQQ.add(qq);
      }
      const quoted=targetFor(row);
      if(quoted?.qq)referencedQQ.add(quoted.qq);
    }
  }
  const context=store.context(key,query,0,{focusQQ:source?.qq,boundary,referencedQQ:[...referencedQQ],cutoff:Number.isSafeInteger(source?.seq)?cutoff:Infinity,keepHistory});
  const memory={summary:context.summary,state:context.state,facts:context.facts,people:context.people,...(context.corrections?.length?{corrections:context.corrections}:{}),...(context.correctionStatus?{correctionStatus:context.correctionStatus}:{}),...(context.groupInterests?.length?{groupInterests:context.groupInterests}:{})};
  const memoryHash=digest(memory),refresh=memoryHash!==checkpoint?.memoryHash||(checkpoint?.turnsSinceMemory??0)>=5;
  const limit=key.startsWith('group:')?40:24;
  const automatic=e=>keepHistory(e)&&automaticHistoryRow(e,boundary);
  const allRows=[...tail].filter(e=>automatic(e)&&(!source||e.direction==='out'||e.seq<=cutoff)).sort((a,b)=>a.at-b.at||a.seq-b.seq).slice(-limit).filter(e=>!currentIds.has(e.id));
  // The DSH session already retains admitted inputs. Repeat a small bridge tail,
  // not the entire window; rebuild after host compaction/clear resets memoryHash.
  const incremental=Boolean(checkpoint?.sessionId&&checkpoint.memoryHash&&checkpoint.seq>0&&!refresh);
  const bridgeIds=new Set(allRows.slice(-6).map(e=>e.id));
  const rows=incremental?allRows.filter(e=>e.seq>checkpoint.seq||bridgeIds.has(e.id)):allRows;
  const makeRow=(e,i)=>({id:e.id,qq:e.qq,nickname:e.nickname??(e.qq===store.botQQ?store.botName??'':''),time:new Date(e.at).toLocaleTimeString('en-GB',{timeZone,hour:'2-digit',minute:'2-digit'}),text:historyExcerpt(e.text,targetIds.has(e.id)||i>=rows.length-8?450:180),
    ...(e.mentions?.length?{mentions:e.mentions}:{}),
    ...(e.channel==='browser'?{channel:'browser'}:{}),
    ...(e.replyToMessageId&&byMessageId.has(e.replyToMessageId)?{replyTo:byMessageId.get(e.replyToMessageId).id}:{})});
  const topicOptions={query,qq:source?.qq,replyToId:target?.id,cutoff:source?cutoff:Infinity,boundary};
  const focusIds=new Set(continuity?.anchorIds(key,topicOptions)??[]);
  const restored=continuity?.recoverSources(key,[...focusIds].filter(id=>!recent.some(e=>e.id===id)),{cutoff:topicOptions.cutoff,botQQ:store.botQQ})??[];
  const focused=[...tail,...restored].filter(e=>automatic(e)&&focusIds.has(e.id)&&!currentIds.has(e.id)&&!rows.some(r=>r.id===e.id)).slice(-4);
  const automaticQuotes=[...focused,...eventSources.filter(automatic)];
  const candidates=[...automaticQuotes,...targets];
  const quoted=[...new Map(candidates.filter(t=>!rows.some(e=>e.id===t.id)&&!currentIds.has(t.id)).map(t=>[t.id,t])).values()].slice(-4);
  const oldExplicit=quoted.filter(t=>boundary&&(!automatic(t)||!Number.isSafeInteger(t.seq))).map(t=>t.id);
  const notSelected=new Set();
  const ordinaryReply=includeEpisodes&&source?.direction==='in';
  const replyMessageId=ordinaryReply&&currentSources.length===1&&!isForwarded(source)&&
    source.replyToMessageId&&!revoked.has(String(source.replyToMessageId))?String(source.replyToMessageId):undefined;
  const replyContext=ordinaryReply&&source.channel==='qq'&&!source.replyToMessageId&&currentSources.length===1&&
    !isForwarded(source)&&continuity?.sharedExperienceSelection&&episodeFollowup(source,
      tail.slice(-6).filter(e=>e.seq<source.seq&&automatic(e)),store.botQQ,
      query=>continuity.sharedExperienceSelection(key,{...topicOptions,query}));
  const followupQuery=replyContext?.query;
  let resolution=replyContext?.unclear?{status:'unclear'}:null;
  const sharedExperiences=ordinaryReply&&!replyContext?.unclear
    ?continuity?.sharedExperienceSelection?.(key,{...topicOptions,query:followupQuery||query,replyMessageId,
      redirect:replyMessageId?currentResult.redirect?.(replyMessageId):undefined,
      onResolution:v=>{resolution=v;},onUnselected:()=>notSelected.add('episode')})??[]:[];
  const relationshipImpressions=ordinaryReply
    ?continuity?.relationshipSelection?.(key,{...topicOptions,episodes:sharedExperiences,onUnselected:()=>notSelected.add('relationship')})??[]:[];
  const cultureQuery=ordinaryReply&&key.startsWith('group:')&&continuity?.enabled('topicMemoryEnabled')
    ?[...currentSources,...targets.filter(row=>row.journalRef&&automatic(row))].filter(row=>!isForwarded(row)&&row.qq!==store.botQQ)
      .map(directText).join('\n').slice(0,1200):'';
  const groupCulture=cultureQuery&&!cultureUnderstanding?selectGroupCulture(store.root,key,{
    query:cultureQuery,boundary,cutoff,corrections:store.corrections,botQQ:store.botQQ,now:continuity.now?.()
  }).map(({term,kind,meaning,scene,status})=>({
    term,kind,meaning,scene,status:status==='confirmed'?'同群多位成员有此用法':'暂定，不能当作已知含义'
  })):[];
  const directQuery=currentSources.filter(e=>e&&e.qq!==store.botQQ&&!isForwarded(e)).map(directText).join('\n');
  const materialQuery=ordinaryReply&&includeSelfMaterials?localMaterialQuery(directQuery,source,targets,tail,e=>
    automatic(e)&&!store.corrections?.unavailable&&!store.corrections?.history?.(key,e)):undefined;
  const visible={scope:key,self:store.botQQ,current:source?{id:source.id,qq:source.qq,nickname:source.nickname,...(mentioned.size?{mentionsByMessage:Object.fromEntries(mentioned)}:{}),...(currentSources.length>1?{ids:[...currentIds],...(targets.length?{replyToByMessage:Object.fromEntries(currentSources.filter(e=>targetFor(e)).map(e=>[e.id,targetFor(e).id]))}:{})}:{}),...(target?{replyTo:target.id}:{})}:null,
    ...(refresh?memory:{memoryUnchanged:true,...(memory.corrections?.length?{corrections:memory.corrections}:{}),...(memory.correctionStatus?{correctionStatus:memory.correctionStatus}:{})}),
    quoted:quoted.map(t=>makeRow(t,rows.length)),...(oldExplicit.length?{用户本轮所引旧原话:oldExplicit}:{}),recent:rows.map(makeRow),...(continuity?.enabled()!==false&&continuity?{social:continuity.view(key,source?.qq,{...topicOptions,includeSelfMaterials,materialQuery,agreements:ordinaryReply,onUnselected:field=>notSelected.add(field)})}:{}),...(sharedExperiences.length?{sharedExperiences}:{}),...(relationshipImpressions.length?{relationshipImpressions}:{})};
  if(resolution){
    visible.episodeGuidance={
      unclear:'指代不清，先问是哪件事，不替另一位发言人选择场次。',
      unavailable:'经历依据不可用。只说当前能核实的事实，缺少依据就问对方，不猜结果、感受或来自哪个群。',
      ambiguous:'同名的不同场次，不能串成一件事。分场说清记录，或先问指哪场。别补写感受或后续。',
      separate:'分别说明每件事，不把一条当作另一条的后续。',
      single:'仅按选中场次最后可核实的说法回答。更正取代旧话，不据此推断此后进度或心情。'
    }[resolution.status];
  }
  const followup=ordinaryReply&&readForumFollowup&&key.startsWith('private:')&&currentSources.length===1
    ?forumFollowup(directQuery,source,recent,e=>automatic(e)&&!store.corrections?.unavailable&&!store.corrections?.history?.(key,e),readForumFollowup,store.botQQ):null;
  if(followup){
    visible.followup=followup.hint;
    if(followup.record)visible.curiosity=[followup.record];
  }else if(ordinaryReply&&curiosity.length)visible.curiosity=curiosity.slice(0,1);
  if(ordinaryReply&&key==='private:'+source.qq&&linkedAccount)visible.linkedAccount=linkedAccount;
  if(ordinaryReply&&key.startsWith('group:')){
    const local=tail.find(e=>e.id===source.id&&e.qq===source.qq&&e.channel==='qq'&&e.direction==='in');
    if(local&&automatic(local)&&!local.private&&!local.confidential&&!isForwarded(local)){
      const quotedAuthor=byMessageId.get(local.replyToMessageId);
      const subjects=local.mentions?.length?local.mentions:
        quotedAuthor?.direction==='in'&&automatic(quotedAuthor)&&!isForwarded(quotedAuthor)&&!quotedAuthor.private&&!quotedAuthor.confidential?[quotedAuthor.qq]:[];
      const evidence=groupAcquaintance(store,key,local,subjects,{allowed:automatic,cutoff:Math.min(...currentSources.map(e=>e.seq))});
      if(evidence)visible.groupAcquaintance=evidence;
    }
  }
  if(groupCulture.length)visible.groupCulture=groupCulture;
  const selection={query:directQuery,cutoff,turnId:source?.id,understanding:cultureUnderstanding,purposeMenu:true};
  const words=ordinaryReply&&speechHabits?speechHabits.select(key,selection):[];
  const wording=words.find(w=>!w.deferred);
  let deferred=words.filter(w=>w.deferred);
  let allowedByCulture=()=>true;
  let cultureHint='',permitWording=Boolean(wording&&!wording.understandingOnly);
  if(ordinaryReply&&cultureUnderstanding){
    const localRows=new Map(tail.map(e=>[e.id,e]));
    const direct=currentSources.every(e=>e.qq===source.qq&&localRows.get(e.id)?.qq===e.qq&&e.channel==='qq'&&!isForwarded(e)&&!e.private&&!e.confidential&&automatic(e));
    const current=direct?directQuery.trim().slice(-1600):'';
    const lookup=conversationReadings(store.root,key,{query:current,wording:wording?.phrase,cutoff,boundary,qq:source.qq,corrections:store.corrections,botQQ:store.botQQ,now:continuity?.now?.()});
    const match=wording&&mentionsCultureTerm(current,wording.phrase);
    allowedByCulture=w=>w.kind!=='slang'&&!conversationReadings(store.root,key,{query:current,wording:w.phrase,cutoff,boundary,
      qq:source.qq,corrections:store.corrections,botQQ:store.botQQ,now:continuity?.now?.()}).restrict;
    deferred=lookup.restrict?[]:deferred.filter(allowedByCulture);
    permitWording=permitWording&&!lookup.restrict&&!match&&wording?.kind!=='slang';
    if(match&&!lookup.restrict&&lookup.entries.length<2)lookup.entries.push({term:wording.phrase,scope:wording.shared?'角色的公开材料':'本会话',
      cue:wording.use,source:wording.sourceKind,lastAt:wording.at,status:'仅见过这种表达场合，未核实具体释义'});
    if(lookup.entries.length) cultureHint='\n[词义线索，仅供理解] '+JSON.stringify(lookup.entries)+
      '。use是使用，quote是引述，explain是解释，deny是否定；disputed有分歧。以当事人本句和眼前语境为先，必要时保留两义或问一句。用自己的话回应，不模仿、不据此给人贴标签。单帧不能证明声音。';
  }
  if(permitWording)visible.optionalWording=[{phrase:wording.phrase,kind:wording.kind,use:wording.use}];
  // Compact speaker table keeps a continuous dialogue cheaper than repeating
  // nicknames, full timestamps and JSON field names in every row.
  const encode=()=>{
    const {recent,quoted,optionalWording,...rest}=visible,speakers=[];
    const row=e=>{let n=speakers.findIndex(p=>p[0]===e.qq);if(n<0){n=speakers.length;speakers.push([e.qq,e.nickname]);}return[e.id,n,e.time,e.text,...(e.mentions?[e.replyTo??null,e.mentions]:e.replyTo?[e.replyTo]:[])];};
    const dialogue=recent.map(row),quotes=quoted.map(row);return JSON.stringify({...rest,speakers,dialogue,...(quotes.length?{quoted:quotes}:{})});
  };
  const attachedFields=()=>[...learningContextFields(visible.social),...(visible.sharedExperiences?.length?['episode']:[]),...(visible.relationshipImpressions?.length?['relationship']:[]),...(visible.curiosity?.length?['curiosity']:[]),...(visible.groupCulture?.length?['group_culture']:[])];
  const learningBefore=attachedFields();let value=encode(),socialReduced=false;
  const dropBridgeRow=()=>{
    const index=visible.recent.findIndex(e=>!targetIds.has(e.id));
    visible.recent.splice(index<0?0:index,1);
  };
  // The host may cite the routing JSON as memory during compaction. Keep
  // temporary wording outside that line and charge its entire hint to this turn.
  let wordingHint=visible.optionalWording?'\n[本轮可选说法] '+JSON.stringify(visible.optionalWording)
    +'\noptionalWording 是可选说法。use 是原话在那个场合的用意。贴合角色卡、已保存的说话偏好和眼前的事时，可以用自己的话接，也可以顺口借用。自称、称呼和正式任务按原设定。':'';
  if(wordingHint && value.length+wordingHint.length>maxChars){
    delete visible.optionalWording;
    wordingHint='';
  }
  while(value.length>maxChars){
    // This reduction can still leave a long, valid topic above 1100 chars.
    // Apply it once, then continue the original stronger budget reductions.
    if(!socialReduced&&visible.social&&JSON.stringify(visible.social).length>1100){socialReduced=true;visible.social.experiences=[];visible.social.opinions=[];visible.social.topics=visible.social.topics.slice(0,1).map(t=>({...t,...(t.discussion?{discussion:trimDiscussion(t.discussion)}:{})}));visible.social.concerns=visible.social.concerns.slice(0,1);visible.social.recentExpression=[];if(JSON.stringify(visible.social).length>1100)visible.social={topics:visible.social.topics,habits:visible.social.habits};}
    else if(visible.recent.length>16)dropBridgeRow();
    else if(visible.facts?.length>1)visible.facts.pop();
    else if(visible.people?.length>2)visible.people.pop();
    else if(visible.people?.some(p=>p.global.length>1)){const p=[...visible.people].reverse().find(p=>p.global.length>1);p.global.pop();}
    else if(visible.summary?.length>200)visible.summary=recentSummary(visible.summary,200);
    else if(visible.recent.some(e=>e.text.length>140)){const e=visible.recent.find(e=>e.text.length>140);e.text=historyExcerpt(e.text,140);}
    else if(visible.people?.some(p=>p.claims.length)){visible.people.find(p=>p.claims.length).claims.pop();}
    else if(visible.relationshipImpressions?.length>1)visible.relationshipImpressions.pop();
    else if(visible.sharedExperiences?.length>1&&resolution?.status==='ambiguous')delete visible.sharedExperiences;
    else if(visible.sharedExperiences?.length>1)visible.sharedExperiences.pop();
    else if(visible.groupCulture?.length>1)visible.groupCulture.pop();
    else if(visible.recent.length>6)dropBridgeRow();
    else if(visible.groupCulture)delete visible.groupCulture;
    else if(visible.curiosity&&!followup?.record)delete visible.curiosity;
    else if(visible.relationshipImpressions)delete visible.relationshipImpressions;
    else if(visible.state?.length>100)visible.state=visible.state.slice(0,100);
    else if(visible.facts?.length)visible.facts.pop();
    else if(visible.people?.length>1)visible.people.pop();
    else if(visible.summary)visible.summary='';
    else if(visible.recent.some(e=>!targetIds.has(e.id)))dropBridgeRow();
    else if(visible.sharedExperiences)delete visible.sharedExperiences;
    else if(visible.quoted.some(e=>e.text.length>140)){const e=visible.quoted.find(e=>e.text.length>140);e.text=historyExcerpt(e.text,140);}
    else if(visible.social)delete visible.social;
    else if(visible.episodeGuidance)delete visible.episodeGuidance;
    else if(visible.recent.length)dropBridgeRow();
    else break;
    value=encode();
  }
  const attachedEpisodes=visible.sharedExperiences??[];
  const episodeCheck=resolution&&currentSources.length===1&&source.channel==='qq'&&!isForwarded(source)&&
    !source.voice&&!source.richContent&&!source.media?.images&&{resolution,replyMessageId,replyToId:target?.id,query:followupQuery||directQuery};
  if(visible.relationshipImpressions?.some(row=>row.episodeId&&!attachedEpisodes.some(e=>e.id===row.episodeId))){
    const stillRelevant=continuity.relationshipSelection(key,{...topicOptions,episodes:attachedEpisodes});
    visible.relationshipImpressions=visible.relationshipImpressions.flatMap(row=>stillRelevant.filter(candidate=>candidate.id===row.id));
    if(!visible.relationshipImpressions.length)delete visible.relationshipImpressions;
    value=encode();
  }
  const evidence=new Set([...visible.recent,...visible.quoted].map(e=>e.id));for(const e of currentSources)evidence.add(e.id);
  const options={currentSources,targets,tail:tail.filter(keepHistory),cutoff,boundary,available:maxChars-value.length-wordingHint.length};
  const material=selectCulture?.(options);
  if(material&&visible.optionalWording?.some(w=>mentionsCultureTerm(w.phrase,material.term)||mentionsCultureTerm(material.term,w.phrase))){
    delete visible.optionalWording;
    options.available+=wordingHint.length;
    wordingHint='';
  }
  // A tracked term has one instruction, even when it also occurs in the B1
  // dictionary. Keep comprehension separate from permission to use it in speech.
  let cultureMaterial=null;
  function addUnderstanding(remaining){
    // Keep local competing senses and corrections visible ahead of a single
    // public author's explanation. Neither hint grants expressive permission.
    let used=0;
    if(cultureHint&&cultureHint.length<=remaining){
      wordingHint+=cultureHint;
      used=cultureHint.length;
    }
    const hint=material?.understandingHint;
    if(hint&&(!used||material.forum)&&used+hint.length<=remaining){
      wordingHint+=hint;
      cultureMaterial={...material,level:'understand',hint};
      used+=hint.length;
    }else if(hint&&used&&mentionsCultureTerm(cultureHint,material.term)){
      cultureMaterial={...material,level:'understand',hint:cultureHint,forum:null,basis:'local'};
    }
    return used;
  }
  const mayExpress=material&&material.level!=='understand';
  if(mayExpress)options.cultureMaterial=material;
  else options.available-=addUnderstanding(options.available);
  const expression=selectExpression?.(options);
  const perspective=selectExpression?expression?.perspective:selectPerspective?.(options);
  if(expression?.culture){
    cultureMaterial=expression.culture;
    wordingHint+=cultureMaterial.hint;
  }else if(mayExpress)addUnderstanding(options.available-(perspective?.hint?.length??0)-(expression?.curiosityHint?.length??0));
  let wordingOpportunity;
  if(deferred.length&&!material&&!wordingHint){
    const uses=deferred.map(w=>w.use).join('、');
    const hint='\n[本轮借词机会] 先判断对方现在想让你做什么。可选用意：'+uses+'。若这正是你准备做的回应，用 social_recall 的 wording 取一句（use 填对应的用意，evidence 填 '+source.id+'），再决定怎样说。只问事实、转述、拒绝或用途不合就直接回答。';
    const used=value.length+(perspective?.hint?.length??0)+(expression?.curiosityHint?.length??0);
    if(used+hint.length<=maxChars){
      wordingHint=hint;
      wordingOpportunity={choices:deferred,selection,allowedByCulture};
    }
  }
  return{value,speakerRelation:source&&context.people?.find(p=>p.qq===source.qq)?.relationship,wordingHint,perspective,expression,cultureMaterial,cultureGuard:material,visible,evidence,topicSources:[...tail,...restored].filter(e=>evidence.has(e.id)),topicRecovery:{restored:restored.filter(e=>visible.quoted.some(q=>q.id===e.id)).map(e=>e.id),missing:continuity?.enabled('topicSourceRecallEnabled')!==false?[...focusIds].filter(id=>!tail.some(e=>e.id===id)&&!restored.some(e=>e.id===id)):[]},learningContext:{before:learningBefore,attached:attachedFields(),notSelected:[...notSelected]},legacyLearning:{before:refresh?[...(memory.summary?['summary']:[]),...(memory.state?['summary_state']:[])]:[],attached:[...(visible.summary?['summary']:[]),...(visible.state?['summary_state']:[])]},maintenance:context.maintenance,
    episodeCheck,wordingOpportunity,withdrawnMessageIds:revoked,delivery:{...checkpoint,seq:store.recent(key,1)[0]?.seq??0,memoryHash,turnsSinceMemory:refresh?0:(checkpoint?.turnsSinceMemory??0)+1}};
}
export function saveDelivery(store,key,value){atomicJson(store.file(key,'context-delivery.json'),value);}
