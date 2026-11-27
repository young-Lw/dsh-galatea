import {continuityOn} from './continuity-controls.mjs';
import {explicitTopicStop} from './active-social-focus.mjs';
import {curiosityDraw} from './conversation-curiosity.mjs';
import {directText,isForwarded} from './inbound-content.mjs';
import {VIDEO_ACTIVITIES} from './life-projects.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource,sourceReceipt,topicTerms} from './topic-sources.mjs';

const day=86400000;
const categories={games:'游戏',music:'音乐',animation:'动画',art:'绘画',food:'美食',science:'科普',technology:'科技',reading:'阅读',outdoor:'户外',history:'历史'};
const normalize=s=>String(s??'').normalize('NFKC').toLowerCase();
const usable=(s,max)=>typeof s==='string'&&s.trim().length>=2&&s.length<=max&&safeCorrectionText(s);
const preference=/你.{0,9}(?:更|最|比较|偏|喜欢|爱玩|爱听|中意|想选)|(?:喜欢|中意).{0,6}(?:哪款|哪种|哪个|哪部)/u;
// These are conservative vetoes. The existing reply model decides the meaning of
// ambiguous requests in context and may ignore even a well-grounded suggestion.
const needsAttention=/帮我|教我|求助|怎么办|怎么(?:办|弄|修|装|设|通关)|如何(?:修|设|装)|(?:请|能不能|能否|能|麻烦).{0,18}(?:整理成|排查|修复|列出|算出|翻译|核对|分析一下|分句)|报错|急用|赶紧|赶时间|催一下|来不及|难过|难受|好累|沮丧|伤心|委屈|心情很差|想哭|安慰|陪陪我/u;
const asksBack=/^(?:(?:那|那么|所以)[，, ]*)?你(?:自己)?(?:呢|怎么看|怎么想|的想法呢)[呀啊呢？?！!。\s]*$/u;
const asksView=/你(?:自己|本人)?(?:最近|平时|个人)?(?:对.{1,24})?(?:怎么看|怎么想|的看法|的想法|有什么体会|同意吗|觉得呢)|你(?:自己|本人)?(?:也|更|最|比较|最近)?(?:喜欢|偏爱|中意|觉得|看过|看了|读过|试过|玩过).{0,35}(?:哪|吗|呢|[？?])/u;
const policy='先回应对方。合得来就自然赞同，有依据的差异才说自己的理由，也可略过。求助先办事，难过先安慰。未解不作答案，用了这条就收住，不另起追问。';

// A dependent clause may borrow its subject. A fresh assertion or named work
// supplies its own subject, even when it has no entry in the character's memory.
const subjectChange=/(?:^|[，,。！？!?\s])(?:说起来|对了|换个|题外话|另外|顺便问|说回|聊点别的|说到别的)/u;
function dependentClause(words){
  if(words.length>48||/[《「【\n；;]/u.test(words)||/[。！？?!]\s*\S/u.test(words)||subjectChange.test(words))return false;
  if(asksBack.test(words))return true;
  const clause=words.replace(/^(?:但是|不过|可是|我觉得|我感觉)[，,\s]*/u,'');
  return /^(?:[这那](?:种|个|样的?)(?:氛围|感觉|意思|味道|说法|印象|部分|细节|效果|时候)[呀啊吧呢嘛哦\s。！？!?～~]*$|(?:这|那|整)(?:首歌|部片|本书|一段|一幕)|(?:尤其是|特别是)[^，。！？?!]{0,24}[这那]|(?:由于|因为)[^，。！？?!]{1,20}的(?:影响|关系|缘故)[呀啊吧呢。]*$|(?:我|你)?(?:一直|原来|刚才)?以为是)/u.test(clause);
}

// Only a named subject from this speaker can resolve the ellipsis. The bot's
// confirmed reply packets connect turns but can never nominate a subject.
function followupSubjects(rt,scope,latest,tail,boundary){
  const anchors=[];
  const question=directText(latest).trim();
  // A concrete phrase such as “那个配色呢” also works for a subject we've
  // never listed: require its first content bigram in the adjacent receipt.
  const head=question.length<=32&&question.match(/^[这那](?:个|种|段|处|里的?)([\p{Script=Han}]{2})[^，,。！？?!；;\n]*[。！？?!]?$/u)?.[1];
  const needsEcho=!dependentClause(question);
  if(needsEcho&&!head)return anchors;
  const prior=tail.filter(e=>e.seq<latest.seq&&e.seq>(boundary?.seq??0)).slice(-16);
  const at=latest.receivedAt??latest.at;
  let seq=latest.seq;
  const parentOf=e=>tail.find(p=>p.channel==='qq'&&p.messageId===e.replyToMessageId&&p.seq<e.seq&&p.seq>(boundary?.seq??0));
  let child=latest;
  for(const row of prior.reverse()){
    const age=at-(row.receivedAt??row.at);
    if(row.seq!==--seq||!(age>=0&&age<180000)||row.channel!=='qq'||!row.messageId||
       child.direction==='in'&&child.replyToMessageId&&child.replyToMessageId!==row.messageId)break;
    const read=readTopicSource(rt.store.root,scope,sourceReceipt(scope,row),{
      cutoff:latest.seq,includeSourceVisibility:true,botQQ:rt.store.botQQ
    });
    if(!read||read.private||read.confidential||read.directTruncated||rt.store.corrections.history(scope,read))break;
    const words=directText(read).trim();
    if(child===latest&&needsEcho&&!words.includes(head))break;
    if(explicitTopicStop(read)||subjectChange.test(words)||needsAttention.test(words))break;
    if(read.direction==='out'){
      const parent=parentOf(read);
      if(read.qq!==rt.store.botQQ||parent?.direction!=='in'||parent.qq!==latest.qq)break;
    }else{
      if(read.qq!==latest.qq||row.mentions?.length||read.voice||!words||!safeCorrectionText(words)||
         read.replyToMessageId&&parentOf(read)?.qq!==rt.store.botQQ)break;
      anchors.push(normalize(words));
      if(anchors.length>=5||!dependentClause(words))break;
    }
    child=read;
  }
  return anchors;
}

function relevance(query,terms,row){
  const topic=normalize(row.topic);
  if(query.includes(topic))return 5;
  if(topicTerms(topic).filter(word=>terms.has(word)).length>=2)return 3;
  if(row.category&&preference.test(query)&&query.includes(row.category)&&row.kind==='个人看法')return 1;
  return 0;
}

function scopedOpinions(rt,scope,tail,cutoff,boundary,query,terms,anchors){
  const memory=rt.continuity?.data.scopes?.[scope];
  const sources=new Map(tail.map(e=>[e.id,e]));
  return (memory?.opinions??[]).slice(0,8).flatMap(o=>{
    let category=categories[rt.selfMemory?.data.interests?.[o.topic]?.kind];
    if(!usable(o.topic,24))return [];
    const namedCategory=Object.values(categories).find(label=>query.includes(label));
    if(!relevance(query,terms,{topic:o.topic,category,kind:'个人看法'})&&!(namedCategory&&preference.test(query))&&
       !anchors.some(words=>words.includes(normalize(o.topic))))return [];
    if(!Array.isArray(o.evidence)||!o.evidence.length||o.evidence.length>8)return [];
    const events=o.evidence.map(id=>sources.get(id)?.channel==='qq'&&readTopicSource(rt.store.root,scope,sourceReceipt(scope,sources.get(id)),{cutoff,includeSourceVisibility:true,botQQ:rt.store.botQQ}));
    if(events.some(e=>!e||e.direction!=='in'||e.private||e.confidential||e.seq<=(boundary?.seq??0)||rt.store.corrections.history(scope,e)))return [];
    if(!events.some(e=>topicTerms(o.topic).some(term=>normalize(directText(e)).includes(term))))return [];
    if(!category&&namedCategory&&events.some(e=>directText(e).includes(o.topic)&&directText(e).includes(namedCategory)))category=namedCategory;
    return [{kind:'个人看法',field:'opinion',topic:o.topic,text:o.view,category,basis:'本会话发言中形成并保存的看法',at:o.at,local:true,people:events.map(e=>e.qq)}];
  });
}

function lifeExperiences(rt,asOf){
  const days=rt.expansion?.diary?.data.days;
  if(!days||!rt.cfg.controls?.expandedLifeEnabled)return [];
  const results=new Map((rt.continuity?.data.experiences??[]).map(row=>[row.event,row]));
  return Object.values(days).flatMap(d=>(d.events??[]).flatMap(e=>{
    if(!e?.id||e.status!=='completed'||e.affectInterrupted||!Number.isFinite(e.start)||!Number.isFinite(e.end)||e.end<=e.start||
       !usable(e.title,90)||!usable(e.activity,36)||e.video||VIDEO_ACTIVITIES.includes(e.activity))return [];
    const r=results.get(e.id);
    const detail=r?.activity===e.activity&&r.title===e.title&&r.at<=asOf&&usable(r.detail,90)?r.detail:'';
    return [{kind:'已发生的角色经历',field:'experience',topic:e.title,text:e.activity+' · '+e.title+(detail?'。'+detail:''),activity:e.activity,detail,basis:'角色日程已完成',at:e.end}];
  }));
}

/** Read-only projection for a single ordinary turn; the caller supplies the
 * already filtered same-conversation window and its remaining character budget. */
function hasRoomInConversation(rt,scope,job,{currentSources,targets,tail,boundary}){
  const J=rt.store.corrections;
  if(!J||J.unavailable||job.soft||job.timing?.urgent||!currentSources.length||
     currentSources.some(e=>!e||e.qq!==job.source?.qq||e.direction!=='in'||e.channel!=='qq'||e.private||e.confidential||isForwarded(e)||
       e.seq<=(boundary?.seq??0)||!tail.some(row=>row.id===e.id&&row.qq===e.qq)||J.history(scope,e)))return false;
  if(scope.startsWith('group:')&&(currentSources.some(e=>e.mentions?.length||e.replyToMessageId&&!targets.some(q=>q.messageId===e.replyToMessageId&&q.qq===rt.store.botQQ))||
     targets.some(e=>e.qq!==rt.store.botQQ)))return false;
  return !currentSources.some(e=>explicitTopicStop(e)||needsAttention.test(directText(e)));
}

export function selectChatExpression(rt,scope,job,options,{ownView,proposal}){
  if(!hasRoomInConversation(rt,scope,job,options))return null;
  const words=directText(options.currentSources.at(-1)).trim();
  const asked=asksBack.test(words)||asksView.test(words);
  const ready=!rt.conversationCuriosity?.blocked&&(rt.conversationCuriosity?.ready?.(scope)??true);
  const curiosityHint=ready&&proposal?.invite?'\n'+proposal.prompt:'';
  // When invited to give an opinion, answer from evidence even between opportunities.
  // Unsolicited additions keep the original curiosity draw and share its cooldown.
  if(asked){
    const perspective=ownView?perspectiveFromSources(rt,scope,job,options):null;
    return perspective?{perspective,kind:'requested'}:null;
  }
  if(!ready)return null;
  const culture=options.cultureMaterial;
  const fits=culture&&culture.hint.length<=options.available;
  if(fits&&culture.level==='respond')return {kind:'culture',culture};
  if(curiosityHint)return curiosityHint.length<=options.available?{curiosityHint,kind:'curiosity'}:null;
  if(fits&&culture.level==='initiate'&&curiosityDraw(rt.conversationCuriosity.seed,options.currentSources.at(-1).id,'culture-initiate')<.125)
    return {kind:'culture',culture};
  const perspective=ownView?perspectiveFromSources(rt,scope,job,options):null;
  if(perspective)return {perspective,kind:'perspective'};
  return {defer:true};
}

export function chatPerspective(rt,scope,job,options){
  return hasRoomInConversation(rt,scope,job,options)?perspectiveFromSources(rt,scope,job,options):null;
}

function perspectiveFromSources(rt,scope,job,{currentSources,tail,cutoff,boundary,available}){
  if(available<125)return null;
  const now=Date.now(),controls=rt.cfg.controls,J=rt.store.corrections;
  const latest=currentSources.at(-1);
  const query=normalize(directText(latest)).trim();
  const anchors=followupSubjects(rt,scope,latest,tail,boundary);
  const terms=new Set(topicTerms(query));
  if(!terms.size&&!anchors.length)return null;
  const recentSpeech=tail.filter(e=>e.seq<=cutoff&&e.seq>(boundary?.seq??0)&&e.direction==='out'&&e.messageId&&e.channel==='qq').slice(-6);
  const memory=rt.selfMemory,videoState=rt.video?.data??{}, candidates=[],questions=[];
  if(continuityOn(controls,'interestOpinionsEnabled')&&memory){
    candidates.push(...scopedOpinions(rt,scope,tail,cutoff,boundary,query,terms,anchors));
    // Global video opinions must still be traceable to autonomous public
    // footage; never reuse a friend's private recommendation as global evidence.
    for(const o of memory.chatVideoOpinions(videoState)){
      candidates.push({...o,kind:'个人看法',field:'interest_opinion',basis:'自主观看的公开视频片段',category:categories[o.category]});
    }
    const questionsAllowed=controls?.curiosityStrength!==0&&rt.continuity?.habitView?.(job.source.qq)?.values?.boundary!=='no_followup';
    for(const key of [scope,'self']){
      for(const c of memory.curiosityCards(key,{videoState,cutoff})){
        if(c.status==='paused')continue;
        if(questionsAllowed&&['open','material'].includes(c.status))questions.push(c);
        const base={topic:c.topic,at:c.at,field:'curiosity',local:key===scope,basis:key===scope?'本会话核对的兴趣记录':'自主观看的公开视频观察'};
        if(c.view)candidates.push({...base,kind:'个人看法',text:c.view});
        if(questionsAllowed&&['open','material'].includes(c.status))candidates.push({...base,kind:'未解问题',text:c.remaining?.[0]??c.question,
          binding:key===scope?{id:c.id,revision:c.revision,pauseRevision:c.pauseRevision}:undefined});
      }
    }
  }
  if(continuityOn(controls,'lifeExperienceEnabled'))candidates.push(...lifeExperiences(rt,now));
  candidates.push(...rt.expansion?.motives?.ordinary?.candidates(scope,latest,query,boundary,questions)??[]);
  // Resolve at most one subject. Naming two different works in the same
  // antecedent doesn't tell us which one "that" refers to.
  const subjects=anchors.length?new Set(candidates.filter(row=>usable(row.topic,90)).map(row=>normalize(row.topic))):null;
  let inherited;
  for(const words of anchors){
    const titles=[...words.matchAll(/《([^《》]+)》/gu)].map(match=>match[1]);
    if(new Set(titles).size>1)break;
    const named=[...subjects].filter(topic=>words.includes(topic));
    if(named.length){if(named.length===1&&(!titles.length||titles[0]===named[0]))inherited=named[0];break;}
    if(words.includes('《'))break;
  }
  const ranked=[];
  for(const row of candidates){
    if(!usable(row.topic,90)||!usable(row.text,220)||!Number.isFinite(row.at)||row.at>now||now-row.at>90*day||
       J.blocked(scope,row.topic,[job.source.qq,...row.people??[]])||J.blocked(scope,row.text,[job.source.qq,...row.people??[]]))continue;
    const direct=relevance(query,terms,row)||(row.motive?2:0);
    const borrowed=!direct&&inherited===normalize(row.topic)&&!row.motive;
    if(!direct&&!borrowed)continue;
    if(recentSpeech.some(e=>alreadyShared(row,e,borrowed)))continue;
    const score=direct||0.5;
    ranked.push({row,score});
  }
  ranked.sort((a,b)=>b.score-a.score||
    (preference.test(query)?Number(b.row.kind==='个人看法')-Number(a.row.kind==='个人看法'):0)||
    Number(!!b.row.motive)-Number(!!a.row.motive)||Number(!!b.row.local)-Number(!!a.row.local)||b.row.at-a.row.at);
  const best=ranked[0]?.row;
  if(!best)return null;
  const line='\n[本轮可选自身视角] '+JSON.stringify({种类:best.kind,主题:best.topic,内容:best.text,依据:best.basis,...(best.binding?{curiosity:best.binding.id}:{})})+'。'+policy+
    (best.kind==='未解问题'?'这里的疑问只表示自己还没弄明白，不把它抛给对方。':'');
  return line.length<=available?{hint:line,kind:best.kind,binding:best.binding,field:best.field,motive:best.motive}:null;
}

function alreadyShared(row,event,borrowed){
  const words=normalize(event.text),topic=normalize(row.topic);
  if(words.includes(normalize(row.text)))return true;
  if(!borrowed||!row.activity)return words.includes(topic);
  // A title in an explanation isn't evidence that the character already
  // shared this activity. Still suppress its distinctive detail without a title.
  const detailTerms=topicTerms(normalize(row.detail).replaceAll(topic,' '));
  if(detailTerms.filter(term=>words.includes(term)).length>=3)return true;
  return words.includes(topic)&&(words.includes(normalize(row.activity))||
    /(?:我|自己|昨天|之前|刚才|最近|上次|那天).{0,16}(?:听|读|做|画|玩|试|去过|看过|练|吃)/u.test(words));
}
