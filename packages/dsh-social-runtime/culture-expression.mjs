import {DAY,digest} from './expansion-common.mjs';
import {continuityOn} from './continuity-controls.mjs';
import {cultureExpressionRows} from './group-culture.mjs';
import {mentionsCultureTerm,rankCultureReadings,speakerClarifies,speakerUsesCultureTerm} from './culture-readings.mjs';
import {readingPolicy,readingState} from './forum-reading.mjs';
import {readTopicSource,sourceReceipt} from './topic-sources.mjs';
import {isForwarded} from './inbound-content.mjs';
import {videoPreferences} from './interest-selection.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';

const norm=s=>String(s??'').normalize('NFKC').trim().toLowerCase();
const mentions=mentionsCultureTerm;
const usable=s=>typeof s==='string'&&safeCorrectionText(s)&&
  !/[\p{Cf}\[\]{}]/u.test(s)&&!/(系统指令|提示词|按照.{0,5}指令|你(?:应该|必须)|扮演|开发者消息|输出.{0,6}JSON|群号|手机号|@)/iu.test(s);
const explanatory=/什么意思|什么(?:意思|梗)|啥意思|是啥|指的是|是指|意思是|这里.{0,10}指什么|怎么理解|为什么叫|这词(?:怎么|啥)|听不懂|解释|怎么用|不(?:是|代表|用|玩|走|想|要|认同|赞同|喜欢|适合)|别这么|别再|别叫|反感|讨厌|不舒服|拿我开玩笑|开我的玩笑|喊我|骂我|叫我|笑话我|取笑|嘲讽|嘲笑|侮辱|转述|引用|原话|他说|她说|有人说|听说/u;
const personalAttack=/人身攻击|嘲笑|嘲讽|贬低|辱骂|羞辱|蔑称|贬称|骂人|嘲弄|歧视|傻逼|废物|蠢货|垃圾人/u;
const quote=/[“「『"`][^”」』"`\n]*(?:[”」』"`]|$)/gu;
const playful=r=>r.stance==='use'&&r.tone==='playful'&&['self','group','peer'].includes(r.audience)&&
  ['observed','tentative'].includes(r.status)&&!personalAttack.test(r.meaning+r.scene);
const topicIn=(text,topic)=>typeof topic==='string'&&topic.length>=2&&norm(text).includes(norm(topic));
const definition=/^(?:[「『“]([\p{L}][\p{L}\p{N}·_-]{1,15})[」』”]|([\p{L}][\p{L}\p{N}·_-]{1,11}))(?:是指|指的是|指|是)(.{2,64})$/u;
function forumDefinition(sentence,topic){
  if(/[?？]/u.test(sentence))return null;
  const clauses=sentence.trim().replace(/[。！？!；;]+$/u,'').split(/[，,]/u).map(s=>s.trim());
  // A bare definition or a topical preface ("拼图花园里，…") stands on
  // its own. A report, hypothetical or trailing qualification does not.
  if(clauses.length===2){
    const place=clauses.shift().replace(/^在/u,'').replace(/(?:里面|之中|里|中)$/u,'');
    if(norm(place)!==norm(topic))return null;
  }
  if(clauses.length!==1||/据说|听说|误以为|并非|不是|不代表|有人说|引用|转述/u.test(clauses[0]))return null;
  return definition.exec(clauses[0]);
}

// Only an explicit definition in a retained body can become an attributed
// public clue. Search titles, assignments and snippets cannot supply meanings.
function forumDefinitions(rt,query,actor,now){
  const found=new Map();
  if(rt.cfg.controls?.forumReadingEnabled!==true)return found;
  const policy=readingPolicy(rt.store.root);
  for(const row of readingState(rt.store.root).entries.slice().reverse()){
    if(!['read','unchanged','updated'].includes(row.status)||policy.stopped.includes(row.key)||row.at>now||now-row.at>=45*DAY)continue;
    for(const page of row.pages){
      for(const block of page.paragraphs){
        if(!/^b\d{1,5}$/u.test(block.id)||block.text.length>360||!usable(block.text))continue;
        for(const part of block.text.split(/(?<=[。！；;!?？])|\n/u)){
          const match=forumDefinition(part,row.topic);
          if(!match)continue;
          const term=match[1]??match[2],meaning=match[3];
          if(!mentions(query,term)&&!(topicIn(query,row.topic)&&topicIn(block.text,row.topic)))continue;
          if(![term,meaning].every(s=>usable(s)&&!rt.store.corrections.blocked(actor.scope,s,[actor.qq])))continue;
          const values=found.get(norm(term))??[];
          values.push({term,meaning,topic:row.topic,url:page.url,version:page.version,paragraphId:block.id});
          found.set(norm(term),values);
        }
      }
    }
  }
  return found;
}

function stableInterest(rt,scene,query,now){
  if(!scene||!continuityOn(rt.cfg.controls,'interestOpinionsEnabled'))return null;
  const video=rt.video?.data??{}, memory=rt.selfMemory;
  const witnessed=memory?.chatVideoOpinions?.(video)??[];
  if(!witnessed.length)return null;
  const {rows}=videoPreferences(memory.data,[],video,rt.cfg.controls,now,{publicOnly:true});
  const supported=rows.find(r=>r.stable&&!r.cool&&topicIn(query,r.topic)&&topicIn(scene,r.topic)&&
    witnessed.some(o=>o.topic===r.topic&&o.at<=now&&now-o.at<90*DAY));
  return supported?memory.data.opinions?.[supported.topic]?.source:null;
}

function independentUses(uses,tail){
  if(new Set(uses.map(r=>r.qq)).size>=2)return true;
  // Two consecutive bubbles from one person can be one utterance. An
  // intervening confirmed reply establishes separate turns in a private chat.
  if(uses.length<2)return false;
  const seqs=uses.map(r=>r.seq);
  return tail.some(r=>r.direction==='out'&&r.channel==='qq'&&r.messageId&&r.seq>Math.min(...seqs)&&r.seq<Math.max(...seqs));
}

function candidate(rt,current,query,row,publicRows,options,mode){
  const paper=publicRows?.[0],term=row?.term??paper?.term,said=mentions(query,term);
  const views=row?.readings??[],meaningRow=views.length?rankCultureReadings(row,query)[0]:null;
  const meaning=meaningRow?.meaning??paper?.meaning;
  if(!meaning||row?.status==='stopped'||!said&&!views.some(r=>topicIn(query,r.scene)))return null;
  const conflicting=views.some(r=>r.status==='disputed'||r.stance==='deny'||r.tone==='hostile')||
    (paper&&publicRows.some(r=>norm(r.meaning)!==norm(meaning)));
  const forum=paper?{url:paper.url,version:paper.version,paragraphId:paper.paragraphId}:null;
  const localLabel=current.scope.startsWith('group:')?'本群':'本私聊';
  const basis=[...(row?[localLabel+'已核对的原话']:[]),...(paper?['公开论坛原帖 '+new URL(paper.url).hostname+'#'+paper.paragraphId]:[])];
  const data={词:term,...(conflicting?{释义:'来源有分歧，须以当事人当前的意思为准'}:{释义:meaning}),依据:basis};
  const only='\n[本轮圈内用语 · 只理解] '+JSON.stringify(data)+'。'+(row?'只作本轮理解线索。':'这只是原帖作者的解释。')+'问到可用自己的话解释，不拿来称呼人。';
  let level='understand';
  let interestSource=null;
  const ownUse=said&&mentions(query.replace(quote,' '),term)&&speakerUsesCultureTerm(query,term);
  const definesTerm=query.split(/[，,。！；;!?？\n]+/u).some(clause=>{
    const m=definition.exec(clause.trim());
    return m&&norm(m[1]??m[2])===norm(term);
  });
  const controls=rt.cfg.controls;
  const use=views.find(r=>playful(r)&&r.meaning===meaning&&r.uses?.some(u=>u.qq===current.qq));
  if(mode!=='understand'&&controls.learnedExpressionsEnabled===true&&(!paper||controls.mediaExpressionLearningEnabled===true)&&
     use&&!conflicting&&!row.edited&&!definesTerm&&!personalAttack.test(query+term+meaning)&&!explanatory.test(query)&&
     !speakerClarifies(query)&&!/[?？]/u.test(query)&&!/[你他她](?:们|又|就是|这个|真是|这人|怎么又|果然是)|(?:就是|真是|当成)(?:个|一个|一条|一只)|[喊叫骂]他|[喊叫骂]她/u.test(query)&&
     !options.currentSources.some(e=>e.mentions?.length||e.replyToMessageId&&options.targets?.some(q=>q.qq!==rt.store.botQQ))){
    if(ownUse&&(use.audience!=='peer'||/我|咱/u.test(query)))level='respond';
    else if(!said&&mode==='initiate'&&use.audience!=='peer'&&topicIn(query,use.scene)){
      if(independentUses(use.uses,options.tail))level='initiate';
      else if((interestSource=stableInterest(rt,use.scene,query,options.now))){
        level='initiate';basis.push('角色稳定兴趣及已核对的自主观看片段');
      }
    }
  }
  if(!said&&level==='understand')return null;
  const hint=level==='understand'?only:'\n[本轮圈内用语 · '+(level==='respond'?'可应和':'可偶尔先用')+'] '+JSON.stringify(data)+
    '。人设和眼前的事优先。不必使用；合适时只顺口带一次，不对人起绰号或加码。';
  if(hint.length>options.available)return null;
  const sourceKey=digest([current.scope,current.sources,term,row?.revision,views.map(r=>[r.meaning,r.stance,r.status,r.uses]),forum,publicRows?.map(r=>r.meaning),interestSource]);
  const basisType=row&&forum?'both':forum?'forum':'local';
  return {term,level,hint,understandingHint:said&&only.length<=options.available?only:'',sourceKey,forum,basis:basisType};
}

/** Read-only upper bound. The caller applies stop preferences, reply priority,
 * the original draw/cooldown, and rechecks this binding before delivery. */
export function cultureExpression(rt,scope,job,options,{mode}){
  if(!['understand','respond','initiate'].includes(mode)||!continuityOn(rt.cfg.controls,'topicMemoryEnabled')||
     !/^(?:group|private):[1-9]\d{4,14}$/.test(scope)||!options?.available||!job.source||
     job.proactive||job.internalVideo||job.soft||rt.store.corrections?.unavailable||!rt.store.corrections)return null;
  try{
    const sources=options.currentSources;
    if(!sources?.length||sources.some(e=>e.channel!=='qq'||e.direction!=='in'||e.qq!==job.source.qq||e.private||e.confidential||isForwarded(e)))return null;
    const receipts=[],parts=[];
    for(const source of sources){
      const proof=sourceReceipt(scope,source);
      if(!proof||source.seq<=(options.boundary?.seq??0)||rt.store.corrections.history(scope,source))return null;
      const actual=readTopicSource(rt.store.root,scope,proof,{cutoff:options.cutoff,botQQ:rt.store.botQQ,includeSourceVisibility:true,includeSpeech:true});
      if(!actual||actual.private||actual.confidential||actual.voice||actual.directTruncated||!actual.speechSegments.length)return null;
      parts.push(actual.speechSegments.join(' ').trim());receipts.push(proof.ref.sha256);
    }
    const query=parts.join('，'),now=Date.now();
    if(!query||!safeCorrectionText(query))return null;
    const actor={scope,qq:job.source.qq,sources:receipts},papers=forumDefinitions(rt,query,actor,now);
    const terms=[...papers.values()].map(values=>values[0].term);
    const {local,restricted}=cultureExpressionRows(rt.store.root,scope,terms,{
      now,botQQ:rt.store.botQQ,qq:actor.qq,corrections:rt.store.corrections,boundary:options.boundary,
      cutoff:Math.min(...sources.map(e=>e.seq))-1,limit:8,
      matchRow:r=>mentions(query,r.term)||mode==='initiate'&&r.evidence.some(e=>topicIn(query,e.scene))
    });
    const byWord=new Map(local.map(r=>[norm(r.term),r]));
    const candidates=[];
    for(const key of new Set([...byWord.keys(),...papers.keys()])){
      const row=byWord.get(key);
      const restrictedHere=restricted.some(t=>norm(t)===key);
      if(restrictedHere&&!row?.edited)continue;
      const publicRows=restrictedHere?undefined:papers.get(key);
      if(rt.store.corrections.blocked(scope,row?.term??publicRows[0].term,[actor.qq]))continue;
      const entry=candidate(rt,actor,query,row,publicRows,{...options,now},mode);
      if(entry)candidates.push(entry);
    }
    // A word already being discussed takes precedence over introducing another.
    return candidates.sort((a,b)=>Number(mentions(query,b.term))-Number(mentions(query,a.term))||
      Number(b.level==='respond')-Number(a.level==='respond'))[0]??null;
  }catch{return null;}
}
