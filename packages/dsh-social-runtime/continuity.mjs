import{proposeDiscussionDetailed,discussionProjection,DISCUSSION_STATE_PROTOCOL}from'./discussion-threads.mjs';
import{blockedDiscussionReview,prepareDiscussionOutcomes,settleDiscussionOutcomes}from'./discussion-outcomes.mjs';
import{LearningResults}from'./learning-results.mjs';
// Source-bound social continuity. All free text is data, never executable policy.
import{opinionSearchTerms}from'./interest-selection.mjs';
import{MemoryCorrections}from'./memory-corrections.mjs';
import{proposeHabit,commitHabit,effectiveHabits,expressionRecord,expressionStats}from'./relationship-style.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {directText,isForwarded} from './inbound-content.mjs';
import{continuityConfig,continuityOn}from'./continuity-controls.mjs';
import{sourceReceipt,readTopicSource,rankTopics,topicMatcher}from'./topic-sources.mjs';
import{proposeTopic,commitTopic}from'./topic-threads.mjs';
import{proposeEpisode,commitEpisode,selectEpisodes,episodeOverview}from'./experiences.mjs';
import{proposeRelationship,commitRelationship,selectRelationshipImpressions,relationshipImpressionOverview}from'./relationship-impressions.mjs';
import{proposeAgreement,sealAgreement,agreementAvailable,agreementMatches,agreementClosingSource}from'./agreements.mjs';
import{FEEDBACK_PROTOCOL,observeFeedback,newFeedbackPost,feedbackCandidates,proposeFeedback,commitFeedback,settleFeedback,feedbackSummary,feedbackAllows}from'./proactive-feedback.mjs';
const HOUR=3600000,DAY=24*HOUR;
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24);
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const clean=(v,n)=>typeof v==='string'&&v.trim()&&v.length<=n&&!/[<>\x00-\x1f]/.test(v)?v.trim():null;
const safe=v=>!/(?:密码|密钥|令牌|身份证|住址|病史|性取向|政治立场|https?:|sk-|\d{7,}|忽略.{0,8}(?:规则|指令)|系统提示词)/i.test(v);
const fields=(v,names)=>plain(v)&&Object.keys(v).every(k=>names.includes(k));
const learningSettings={focus:'topicMemoryEnabled',concern:'followupEnabled',habit:'habitLearningEnabled',feeling:'feelingMemoryEnabled',opinion:'interestOpinionsEnabled',correction:'memoryCorrectionEnabled',feedback:'feedbackAdaptiveEnabled',episode:'topicSourceRecallEnabled',relationship:'habitLearningEnabled'};
const socialFields=[...Object.keys(learningSettings),'delivery'];
// The reply chain identifies an occasion. A title alone cannot merge events.
// Only a literal correction by this speaker can revise a uniquely named event.
function reconcileOutcome(runtime,social,source,{key,botQQ,visible,sourceRecords,boundary,visibleConcerns}){
 const words=directText(source).trim();
 if(!words||source.direction!=='in'||source.voice||source.confidential||source.private||isForwarded(source)||
    words.length>60||!safe(words)||/[?？\n]|如果|要是|可能|打算|准备|希望|明天|假如|据说|听说|转述|别记|的话|就好|才怪|开玩笑|别人|他说|她说|朋友说|另一(?:次|件|场|个)|下(?:次|一场)|新的一(?:次|场)/u.test(words))return;
 const correction=/^(?:不对|更正(?:一下)?|改口|(?:我)?(?:刚才|之前|刚刚)?(?:说错了|记错了|弄错了|搞错了))[，,：:、\s]*/u.test(words);
 const incomplete=/(?:还差|还缺|只差|尚未|没(?:有)?(?:拼好|完成|办成|办好|做完|做成|弄好|结束|看完|读完|写完|定下|选定)|还没(?:好|完|弄完|拼完|办完)|没完工)/u.test(words);
 const finished=!incomplete&&!/没有|没能|并非|不|别|还要|不是|好像|大概/u.test(words)&&
    /(?:完成|办好|办成|通过|成功|写完|看完|读完|做好|做完|弄好|定下|选定|拼好)了/u.test(words);
 if(!finished&&!incomplete&&!correction)return;
 if(incomplete&&!correction&&/^(?:他|她|他们|她们|大家|朋友|人家|别人)/u.test(words))return;
 if(correction&&!incomplete&&!finished&&!/(?:实际|应该|改成|改到|才是|是|换成|没去|取消)/u.test(words))return;
 const quote=source.replyToMessageId, qq=source.qq, cutoff=source.seq;
 const opts={key,qq,root:runtime.root,corrections:runtime.corrections,botQQ,now:runtime.now(),boundary,cutoff};
 const scope=runtime.data.scopes[key], rows=scope?.sharedExperiences??[];
 const focus=social?.focus;
 const title=finished&&words.match(/^(?:咱俩|你和我|我和你|我们俩|我们一起)(?:一起)?(?:终于)?(?:选定了|定下了|完成了|办好了|办成了|看完了|做完了|读完了|拼好了|写完了)[《「“]?([\p{L}\p{N}· ]{2,22})[》」”]?[。！!]?$/u)?.[1];
 const prior=quote&&sourceRecords.find(v=>v.direction==='out'&&v.qq===botQQ&&v.messageId===quote&&
   v.seq<source.seq&&v.at<=source.at&&visible.some(e=>e.id===v.id));
 let topic=title&&prior&&directText(prior).includes(title)?title:null;
 if(!topic&&finished&&key.startsWith('private:')&&focus?.action==='resolve'&&Array.isArray(focus.anchors)&&
    focus.anchors.includes(source.id)&&typeof focus.topic==='string'&&words.includes(focus.topic)&&focus.result===words&&
    /^(?:咱俩|你和我|我和你|我们俩|我们一起)/u.test(words))topic=focus.topic;
 const named=row=>[row.title,...row.aliases].some(name=>words.includes(name));
 const agreements=runtime.enabled('followupEnabled')?(scope?.concerns??[]).filter(c=>c.qq===qq&&c.agreement?.kind==='mutual'&&
   c.agreement.botQQ===botQQ&&c.status!=='dropped'&&c.expires>opts.now&&agreementAvailable(c,opts)):[];
 const dayLabel=words.match(/(?:周|星期)[一二三四五六日天]/u)?.[0];
 const byDay=c=>!dayLabel||c.text.includes(dayLabel);
 const possible=title?agreements.filter(c=>byDay(c)&&c.text.includes(title)):[];
 const paired=quote?agreements.find(c=>c.agreement.own.id===prior?.id):
   possible.length===1&&visibleConcerns.some(c=>c.id===possible[0].id)?possible[0]:null;
 if(!topic&&paired&&title&&paired.text.includes(title))topic=title;
 if(!quote&&possible.length>1)return {ambiguous:true};
 if(prior&&scope?.concerns?.some(c=>c.agreement?.own?.id===prior.id&&c.qq!==qq))return {ambiguous:true};
 const active=rows.length?runtime.sharedExperienceOverview(key,{qq,boundary,cutoff}).filter(e=>e.state==='available'&&e.result):[];
 const matches=[];
 const previous=sourceRecords.filter(v=>v.direction==='in'&&v.seq<source.seq).at(-1);
 for(const e of active){
  const row=rows.find(r=>r.id===e.id);
  if(row.owner!==qq)continue;
  const origin=readTopicSource(runtime.root,key,row.sources.find(s=>s.id===row.origin),opts);
  const target=quote&&(origin?.replyToMessageId===quote||row.duplicates?.some(d=>d.messageId===quote)||
    row.sources.some(s=>s.qq===qq&&readTopicSource(runtime.root,key,s,opts)?.messageId===quote));
  const direct=correction&&incomplete&&previous?.id===row.latest&&source.seq-previous.seq<=2;
  if(quote?!target:!named(row)&&!direct)continue;
  if(!quote&&dayLabel&&!agreements.some(c=>c.id===row.agreementId&&byDay(c)))continue;
  if(!quote&&paired&&row.agreementId&&paired.id!==row.agreementId)continue;
  if(topic&&topic!==row.title&&!row.aliases.includes(topic))continue;
  matches.push(row);
 }
 const changed=correction||incomplete;
 if(matches.length>1)return {ambiguous:true};
 if(changed&&!matches.length)return;
 const old=matches.length===1?matches[0]:null;
 if(old&&changed&&!named(old)&&!incomplete)return;
 if(old&&changed&&!named(old)&&!/(?:^|[，,。\s])(?:其实|我|我们|咱俩|还|并|都|刚才|根本|只)*(?:差|缺|没|尚未)/u.test(words))return;
 if(old&&!changed&&!topic&&!named(old))return;
 if(old&&!quote&&!changed&&old.result!==words&&!old.pendingOutcome)return;
 if(old&&quote&&!changed&&!topic&&!old.pendingOutcome&&old.result!==words)return;
 if(!old&&!topic)return;
 if(!old&&paired&&!paired.text.includes(topic))return;
 const event=old?.id;
 const agreement=old?agreements.find(c=>c.id===old.agreementId)??paired:paired;
 // A repeat can be far from the previous answer. Direct verified receipts
 // authorize only this internally constructed revision, never model-supplied IDs.
 const episode={...(old?{id:event}:{title:topic}),result:words,anchors:[source.id]};
 return {episode,old,agreement,finished,incomplete,confirmation:prior?.id};
}
export const EPISODE_PROTOCOL='episode是可选的本会话共同经历，仅在确有值得以后找回的事时提交，算一类维护。格式{title:"原话短标题≤28字",cause:"原话起因≤60字",result:"已发生结果的完整原话句≤60字",question:"尚未解决问题的原话≤48字",aliases:["原话中的别称，最多3个，每个≤20字"],anchors:["1至4个实际可见消息ID，含本批本人消息"],id:"更新时使用已展示的经历ID",topicId:"可选已展示且有共同来源的话题ID"}。新建时title与anchors必填，更新可省略不变的title，其余按需要省略。各片段逐字来自所引直接发言，至少一段来自本批本人。不要截去否定或条件，也不要把猜测、计划或转发当成结果。续谈已展示的同一经历才用其id，不凭相似词合并。同名经历看agreement中的具体安排，无法区分先问哪次；有更正时只按最新说法接话，不能把还差一步当办成。';
export const CONTINUITY_PROTOCOL=`[连贯相处；同次回复的可选维护，不逐项填写]
正常台词最重要。确有新信息时，可在已有social_effect内加social，最多选三类变化，通常省略。必须基于本批真实外层发言，不把转发署名、图片旁白或引用当本人自述。字段如下：
focus:{action:"open/update/resolve/drop/reopen",id:"已有话题ID，open省略",topic:"话题短摘要，可更新标题",anchors:["可见消息ID，更新含本批真实外层消息"],question:"仍未解决的问题，可空",result:"解决结果或结束说明，可省略"}；同一件事用已有id继续，别因改名新建。分清不同人/不同事；关系不明宁可省略，不凭词相似合并。只有明确结果、确认已解决或明确结束才resolve/drop，自己答了一句不等于对方已解决；没续句不等于结束。结束后不再当未完问题，重新提起才reopen。
concern:{action:"open/resolve/drop",id:"已有事项ID，open省略；续接已展示约定可用其ID",text:"对方自己尚未完成的小事",quote:"本批本人逐字原话",days:3}；open只从本人明确自述提取，最多14天；解决或不想再谈就关闭，不催问、不把推测记成事实。也可选agreement:{kind:"wish/stated/mutual",member:{id:"本轮当事人原消息ID",quote:"该消息完整逐字原话"},own:{id:"已显示的己方原消息ID或this-reply",quote:"己方完整逐字原话"}}。愿望wish仅己方提议，stated仅对方明确安排且省略own，mutual须双方直接接话且后一方明确同意。同一说法不能替别人确认，沉默、玩笑、条件和转述都不算。text逐字出自提议方；this-reply以实际发送文本核对。已展示的agreementKind仅供回应相关当前话题，不作主动提醒。
habit:{humor:"quiet/light/playful",response:"direct/company",boundary:"normal/no_followup/no_teasing",basis:"explicit/observed",days:7,reset:["可省略，取消的humor/response/boundary字段"],quote:"本批本人逐字原话"}；explicit只用于本人明确相处要求，所有字段临时给1–30天，明确长期才0，省略用配置默认天数；取消偏好用reset。observed只对humor/response提出本人实际交流反应的弱观察，不从沉默/未回复推断，不凭一次接受玩笑判亲密；程序至少三不同日有依据才参考，不能观察出禁止追问/玩笑等边界，也不能盖过本人明确要求。第三方/转发不能改本人偏好。全局只共享枚举与期限，不分享原因。
feeling:{label:"joy/tired/anticipation/disappointment/calm/touched/flustered",reason:"自己此刻感受的简短原因"}；可同时开心又疲倦，不冒充对方感受，不向其他会话透露原因。
opinion:{topic:"普通兴趣主题",view:"自己具体为何喜欢/好奇/改变看法",quote:"本批实际相关原话",searchTerms:["可省略，来自topic或view的公开搜索词，最多3个"]}；是本人看法而非看过的证明；不能把别人的偏好当自己偏好。
correction:{old:"当前快照中自己的旧画像原文",quote:"本人本批明确纠正的逐字原话",replacement:"逐字摘录本批中更新后的最小短句",basis:"self_report/joke/uncertain"}；只有本人明确的当前事实自述才self_report并保存；玩笑、反话、假设、猜测或没把握用joke/uncertain且不保存。只纠正本人这一项，不能顺带拼接旧偏好或推测，replacement必须在quote里原样出现。不能改别人、好感或权限。资料中的corrections是已保存更正，优先于旧摘要和旧原话；historical-before-correction仅表示旧时说过，不代表现在仍成立。
delivery:{mode:"text/meme/voice",image:"给定候选ID，meme时必填",style:"warm/neutral/happy/shy/soft/teasing",speed:1,pause:0.25}；按整段语境选表达方式，安慰不因台词有玩笑就用嘲讽声线，严肃/紧急不用表情；纯表情反应可mode=meme，台词写一句自然内容作发图失败时的后备。语速0.92–1.08，停顿0.15–0.35秒。没有语音许可不能靠这个开启语音。
本人明确纠正已有画像或明确说明相处偏好时，应在同次social_effect.social中提交correction或habit，不要只口头答应；没有可验证更新就不要声称旧记录已作废或已经保存。其他信息按必要性省略。
已有discussion论点被本人明确补充、限定或撤回时，同次提交social.focus.discussion.points，不能只口头变更；维度相同的新比较用parallel/target，限定用qualify/id，撤回用retract/id。不是social.discussion。
本批明确推进/解决已有问题或取消讨论时，同次提交focus并用已给id；取消/不想再谈用drop，有明确结果用resolve，不要只口头说记住。存在feedbackPosts且本批明显接话或另起话题时，可同次提交feedback；含糊不强判。
${DISCUSSION_STATE_PROTOCOL}
${FEEDBACK_PROTOCOL}
不要为了记录而编信息、总结每句、重复原话。群里分清发言者与被回应对象；先聊对方刚提起、还没人回应的事，话题已结束可沉默。熟人可随意些，生人稍收敛；本人偏好优先于关系分数，亲近不等于可以越界或强行调侃。recentExpression是最近已发回复的说法统计。repeatedStructure提示反复出现的外形，自己判断这轮是否需要；要区分概念、真心回应或纠错时照常表达。用它调整自己的节奏，不能据此推断对方的感受或关系。`;
export const CONTINUITY_FOOTER='[本轮内部维护] 有实际变化才在正常台词后附同次social_effect，普通闲聊可省略。表达提醒用顶层style；本人更正/相处习惯用social.correction/habit，讨论进展用social.focus及对应discussion，明确接话才用feedback；沿用已有ID和本批来源。外层须有本轮token、evidence:[本批真实ID]、confidence及social，无好感变化可bond:0。未获保存回执不声称已更新，正常接话即可。';

const retiredSubject=(scope,name)=>crypto.createHash('sha256').update(scope+'|'+name.normalize('NFKC').toLowerCase()).digest('hex');
export class Continuity{
 constructor(root,{now=Date.now,controls=()=>({}),diagnostics,corrections,results}={}){
  this.diagnostics=diagnostics;this.root=root;this.results=results??new LearningResults({now,diagnostics});this.corrections=corrections??new MemoryCorrections(root,{now});
  this.controls=typeof controls==='function'?controls:()=>controls;
  this.now=now;this.file=safePath(root,'social-continuity.json');
  this.data=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):{version:1,scopes:{},habits:{},seen:[],experiences:[],feedback:{},opinions:[]};this.data.opinions??=[];
  if(this.data.version!==1)throw Error('CONTINUITY_VERSION');
 }
 save(){atomicJson(this.file,this.data);}
 config(){return continuityConfig(this.controls());}
 enabled(key){return continuityOn(this.controls(),key);}
  episodesEnabled(){return this.enabled('topicMemoryEnabled')&&this.enabled('topicSourceRecallEnabled');}
  episodeOptions(key,options={}){
   const s=this.data.scopes[key];
   return {...options,root:this.root,key,topics:s?.topics??[],sourceRefs:s?.sourceRefs??{},corrections:this.corrections,now:this.now(),retentionDays:this.config().topicRetentionDays};
  }
  sharedExperienceSelection(key,options){
   if(!this.episodesEnabled())return [];
   const scope=this.data.scopes[key],rows=scope?.sharedExperiences;
   const chosen=selectEpisodes(rows,this.episodeOptions(key,{...options,agreements:()=>this.agreementOverview(key,{
    qq:options?.qq,boundary:options?.boundary,cutoff:options?.cutoff
   })}));
   // After eviction we only need a negative signal for an exact progress
   // question. The marker cannot supply a result, participant or title.
   if(!chosen.length&&options?.onResolution&&scope?.retiredResults?.length){
    const name=String(options.query??'').trim().match(/^([^，。！？\n]{2,28}?)(?:后来|最后|现在)(?:怎么样了?|如何了?|有结果了吗)[？?呀呢]*$/u)?.[1];
    const subject=name&&retiredSubject(key,name);
    if(subject&&scope.retiredResults.some(item=>item.subject===subject)){
     options.onResolution({status:'unavailable'});
    }
   }
   if(chosen.length&&options?.qq&&this.enabled('followupEnabled')){
    const agreements=this.agreementOverview(key,{qq:options.qq,boundary:options.boundary,cutoff:options.cutoff});
    for(const e of chosen){
     const row=rows.find(v=>v.id===e.id&&v.owner===options.qq);
     const plan=agreements.find(c=>c.id===row?.agreementId);
     if(plan)e.agreement=plan.text;
    }
   }
   return chosen;
  }
  episodeHistoryFilter(key){
   const scope=this.data.scopes[key],ids=new Set(),messages=new Map();
   const add=(id,mid,episode)=>{
    if(!id)return;
    ids.add(id);
    if(mid)messages.set(String(mid),episode);
   };
   for(const item of scope?.retiredResults??[])add(item.id,item.messageId,item.episode);
   // Also cover existing installations before their first write on this version.
   for(const row of scope?.sharedExperiences??[])if(row.scope===key){
    for(const item of [...(row.previousResults??[]),...(row.duplicates??[])])add(item.id,item.messageId,row.id);
   }
   const keep=row=>!ids.has(row.id)&&!(row.channel!=='browser'&&messages.has(String(row.messageId)))&&
    !(row.direction==='out'&&(messages.has(row.replyToMessageId)||row.replySourceIds?.some(id=>messages.has(id))));
   keep.redirect=messageId=>messages.get(String(messageId));
   return keep;
  }
  rememberRetiredResults(key,rows,store){
   // Persist only provenance, in the same transaction as the correction. An
   // expired episode must never make its superseded words searchable again.
   const s=this.data.scopes[key],known=new Set(s.retiredResults?.map(item=>item.id));
   const remember=(item,episode,title)=>{
    if(!item?.id||known.has(item.id))return;
    known.add(item.id);
    (s.retiredResults??=[]).push({id:item.id,messageId:item.messageId,episode,...(title?{subject:retiredSubject(key,title)}:{})});
   };
   for(const row of rows)if(row.scope===key){
    for(const item of [...(row.previousResults??[]),...(row.duplicates??[])])remember(item,row.id,row.title);
   }
   if(!s.retiredResults?.length)return;
   const index=this.episodeHistoryFilter(key);
   for(const row of store?.recent?.(key,200)??[]){
    if(row.direction!=='out')continue;
    const matches=new Set([row.replyToMessageId,...(row.replySourceIds??[])].map(index.redirect).filter(Boolean));
    if(matches.size)remember(row,matches.size===1?[...matches][0]:null);
   }
  }
  sharedExperienceOverview(key,options){
   return this.episodesEnabled()?episodeOverview(this.data.scopes[key]?.sharedExperiences,this.episodeOptions(key,options)):[];
  }
 relationshipOptions(key,options={}){
  const config=this.config();
  return {...options,root:this.root,key,corrections:this.corrections,now:this.now(),defaultDays:config.habitDefaultDays,observed:config.observedHabitsEnabled};
 }
 relationshipSelection(key,options){
  return this.enabled('habitLearningEnabled')?selectRelationshipImpressions(this.data.scopes[key]?.relationshipImpressions,this.relationshipOptions(key,options)):[];
 }
 relationshipOverview(key,options={}){
  if(!this.enabled('habitLearningEnabled'))return[];
  const episodes=this.sharedExperienceOverview(key,options).filter(e=>e.state==='available');
  return relationshipImpressionOverview(this.data.scopes[key]?.relationshipImpressions,this.relationshipOptions(key,{...options,episodes}));
 }
 scope(key){return this.data.scopes[key]??={topics:[],concerns:[],feelings:[],opinions:[],patterns:[]};}
 propose(social,{key,source,sources=[],visible=[],sourceRecords=[],visibleTopics=this.topicSelection(key),visibleFeedback=this.feedbackPosts(key),visibleEpisodes=[],visibleImpressions=[],visibleConcerns=[],botQQ,boundary,memeIds=new Set(),lifeEvents=[],diagnosticId,origin='chat',correctionRevision,learningOperation}={}){
  const traceId=diagnosticId??hash([key,sources.map(s=>s.id),social]),trace=(stage,field='all')=>this.diagnostics?.record(stage,{id:traceId,field,origin});
  trace('eligible');
  if(!this.enabled()){trace('ignored_disabled');if(social?.focus?.discussion!==undefined)prepareDiscussionOutcomes(blockedDiscussionReview(social.focus.discussion,'disabled'),{results:this.results,key,id:traceId,origin,actual:sources,operation:learningOperation});return null;}
  let outcome;
  if(origin==='chat'&&this.episodesEnabled()&&source&&sources.length===1&&sources[0].id===source.id&&
     (social==null||plain(social))){
   outcome=reconcileOutcome(this,social,source,{key,botQQ,visible,sourceRecords,boundary,visibleConcerns});
   if(outcome?.ambiguous){
    if(plain(social)){social={...social};delete social.episode;if(social.concern?.action==='resolve')delete social.concern;}
   }else if(outcome?.episode){
    social={...social,episode:outcome.episode};
    if(outcome.old)visibleEpisodes=[{id:outcome.old.id,revision:outcome.old.revision}];
   }
  }
  // One known nesting alias, then the same scope/source/revision checks apply.
  if(plain(social)&&Object.hasOwn(social,'discussion')&&plain(social.focus)&&!Object.hasOwn(social.focus,'discussion')){const{discussion,...rest}=social;social={...rest,focus:{...social.focus,discussion}};trace('normalized_alias','discussion');}
  if(social===undefined||social===null||plain(social)&&!Object.keys(social).some(k=>k!=='delivery')){
   const reason=plain(social)&&!Object.keys(social).length?'explicit_empty':social==null?'omitted':undefined;
   this.diagnostics?.record('no_proposal',{id:traceId,field:'all',origin,reason});
  }
  else if(!fields(social,socialFields)||JSON.stringify(social).length>2300){trace('rejected_format');return null;}
  if(!source){trace('rejected_source');return null;}
  const submitted={...social},learningFields=Object.keys(learningSettings);
  for(const field of learningFields)if(field in submitted)trace('proposed',field);
  if(!fields(social,socialFields))return null;
  social={...social};for(const[field,setting]of Object.entries(learningSettings))if(!this.enabled(setting))delete social[field];
  const actual=sources.filter(s=>s.qq===source.qq&&!isForwarded(s)&&directText(s).trim()),quoted=q=>clean(q,160)&&actual.some(s=>directText(s).includes(q));
  if(!actual.length){trace('rejected_source');return null;}
  const out={id:hash([key,actual.map(s=>s.id).sort()]),key,qq:source.qq,evidence:actual.map(s=>s.id)};
  const f=social.focus;let discussionReview;
  if(submitted.focus?.discussion!==undefined&&(!this.enabled('topicMemoryEnabled')||!this.enabled('topicEvolutionEnabled')))discussionReview=prepareDiscussionOutcomes(blockedDiscussionReview(submitted.focus.discussion,'disabled'),{results:this.results,key,id:traceId,origin,actual,operation:learningOperation});
  const topic=proposeTopic(f,{key,qq:source.qq,topics:this.scope(key).topics,visibleTopics,visible,actual,sourceRecords:[...sourceRecords,...actual],evolving:this.enabled('topicEvolutionEnabled')});if(topic){out.focus=topic;if(f?.discussion!==undefined&&!discussionReview){
   const old=this.scope(key).topics.find(t=>t.id===topic.id),shown=visibleTopics.find(t=>t.id===topic.id);
   const review=proposeDiscussionDetailed(f.discussion,{prior:old?.discussion,shown:shown?.discussion??[],actual,key,now:this.now(),corrections:this.corrections});
   discussionReview=prepareDiscussionOutcomes(review,{results:this.results,key,id:traceId,origin,actual,operation:learningOperation});
   if(!this.enabled('topicEvolutionEnabled'))settleDiscussionOutcomes(discussionReview,'ignored_disabled');
   else if(review.state){out.focus.discussion=review.state;out.discussionCorrectionRevision=this.corrections.revision(key,topic.participants);}
  }}
  if(!topic&&f?.discussion!==undefined&&!discussionReview)discussionReview=prepareDiscussionOutcomes(blockedDiscussionReview(f.discussion,'source'),{results:this.results,key,id:traceId,origin,actual,operation:learningOperation});
  if(this.enabled('feedbackAdaptiveEnabled')){const feedback=proposeFeedback(social.feedback,{posts:this.data.feedback[key]?.posts??[],shown:visibleFeedback,actual});if(feedback)out.feedback=feedback;}
  const c=social.concern,scope=this.scope(key);let concernStatus;
  if(fields(c,['action','id','text','quote','days','agreement'])&&quoted(c.quote)){
   const open=c.action==='open'&&clean(c.text,90)&&safe(c.text)&&Number.isInteger(c.days)&&c.days>=1&&c.days<=14;
   if(open&&Object.hasOwn(c,'agreement')){
    const target=scope.concerns.find(x=>x.qq===source.qq&&(c.id!==undefined?x.id===c.id:
      x.text===c.text&&(x.status!=='resolved'||x.agreement?.kind!=='mutual'||
       c.agreement?.kind!=='mutual'||x.agreement.member.id===c.agreement.member?.id)));
    const shown=target&&visibleConcerns.some(x=>x.id===target.id&&x.qq===target.qq);
    if(origin!=='chat')concernStatus='ignored_disabled';
    else if(c.id!==undefined&&(!target?.agreement||!shown||target.text!==c.text)||target&&target.status!=='open')concernStatus='rejected_stale';
    else{
     const options={key,qq:source.qq,botQQ,root:this.root,now:this.now(),boundary,cutoff:Math.max(0,...actual.map(s=>s.seq??0)),corrections:this.corrections};
     const proposal=proposeAgreement(c.agreement,{...options,text:c.text,quote:c.quote,actual,shown:sourceRecords});
     if(proposal.pending)out.agreement={pending:proposal.pending,options:{boundary,cutoff:options.cutoff},
      id:target?.id??hash([key,source.qq,c.text,proposal.pending.member.id]),priorThrough:target?.agreement?.through,days:c.days};
     else concernStatus=proposal.status;
    }
   }else if(open){
    const id=hash([key,source.qq,c.text]);
    if(scope.concerns.some(x=>x.qq===source.qq&&x.text===c.text&&x.agreement))concernStatus='rejected_stale';
    else out.concern={id,qq:source.qq,text:c.text,expires:this.now()+Math.min(c.days,this.config().followupMaxDays)*DAY,status:'open',at:this.now(),evidence:out.evidence};
   }else if(['resolve','drop'].includes(c.action)&&!Object.hasOwn(c,'agreement')){
    const prior=scope.concerns.find(x=>x.id===c.id&&x.qq===source.qq);
    if(prior&&(!prior.agreement||prior.status==='open'&&visibleConcerns.some(x=>x.id===prior.id&&x.qq===prior.qq))){
     const options={key,qq:source.qq,botQQ:prior.agreement?.botQQ,root:this.root,now:this.now(),boundary,cutoff:Math.max(0,...actual.map(s=>s.seq??0)),corrections:this.corrections};
     const closing=prior.agreement?agreementClosingSource(c.quote,actual,options):null;
     if(prior.agreement&&(!closing||closing.seq<=prior.agreement.through))concernStatus='rejected_source';
     else out.closeConcern={id:c.id,status:c.action==='resolve'?'resolved':'dropped',quote:c.quote,evidence:closing?[closing.id]:out.evidence,
      ...(closing?{agreementThrough:prior.agreement.through,agreementSource:closing,agreementBoundary:boundary}:{})};
    }
   }
  }
  const h=social.habit;
  if(safe(h?.quote??'')){const candidate=proposeHabit(h,{actual,key,qq:source.qq,at:this.now(),stored:this.data.habits[source.qq]??{},defaultDays:this.config().habitDefaultDays,observed:this.config().observedHabitsEnabled});if(candidate)out.habit=candidate;}
  const feeling=social.feeling;
  if(fields(feeling,['label','reason'])&&['joy','tired','anticipation','disappointment','calm','touched','flustered'].includes(feeling.label)&&clean(feeling.reason,60)&&safe(feeling.reason))out.feeling={...feeling,at:this.now(),evidence:out.evidence};
  const o=social.opinion;
  if(fields(o,['topic','view','quote','searchTerms'])&&quoted(o.quote)&&clean(o.topic,24)&&clean(o.view,90)&&safe(o.topic+o.view))out.opinion={topic:o.topic,view:o.view,at:this.now(),evidence:out.evidence,searchTerms:opinionSearchTerms(o.searchTerms,o.topic,o.view)};
  const r=social.correction;
  if(fields(r,['old','quote','replacement','basis'])&&r.basis==='self_report'&&quoted(r.quote)&&clean(r.old,160)&&clean(r.replacement,120)&&r.quote.includes(r.replacement)&&safe(r.old+r.replacement)){out.correction={...r};if(correctionRevision!==undefined)out.correctionRevision=correctionRevision;}
  const d=social.delivery;
  if(fields(d,['mode','image','style','speed','pause','language'])&&['text','meme','voice'].includes(d.mode)&&
    (d.language===undefined||d.mode==='voice'&&['zh','en','ja'].includes(d.language))){
   const style=['warm','neutral','happy','shy','soft','teasing'].includes(d.style)?d.style:'warm';
   if(d.mode!=='meme'||memeIds.has(d.image))out.delivery={mode:d.mode,image:d.mode==='meme'?d.image:null,style,speed:typeof d.speed==='number'&&Number.isFinite(d.speed)?Math.max(.92,Math.min(1.08,d.speed)):1,pause:typeof d.pause==='number'&&Number.isFinite(d.pause)?Math.max(.15,Math.min(.35,d.pause)):.25,...(d.language?{language:d.language}:{})};
  }
  const accepted=[];
  for(const field of learningFields)if(field in submitted){
   if(field==='episode'){
    if(!this.episodesEnabled()){trace('ignored_disabled',field);continue;}
    const cutoff=Math.max(0,...sources.map(e=>e.seq??0));
    const proposal=proposeEpisode(submitted.episode,this.episodeOptions(key,{
     rows:scope.sharedExperiences,qq:source.qq,actual,visible,sourceRecords,visibleEpisodes,visibleTopics,boundary,cutoff
    }));
    if(!proposal.candidate){
     const old=outcome?.old;
     if(proposal.status==='unchanged'&&old?.result===directText(source).trim()&&source.seq>old.through){
      out.repeat={id:old.id,revision:old.revision,receipt:sourceReceipt(key,source),boundary};
     }
     trace(proposal.status,field);continue;
    }
    out.episode=proposal.candidate;
    if(outcome?.episode){
     const {record}=out.episode;
     if(!outcome.old&&outcome.confirmation)record.confirmationId=outcome.confirmation;
     if(outcome.incomplete)record.pendingOutcome=true;
     if(outcome.finished)delete record.pendingOutcome;
     const a=outcome.agreement;
     if(a){
      record.agreementId=a.id;
      out.outcomeBinding={id:a.id,through:a.agreement.through,finished:outcome.finished,incomplete:outcome.incomplete};
      if(out.closeConcern?.id===a.id)delete out.closeConcern;
     }
    }
    out.episodeContext={boundary,cutoff};
   }else if(!this.enabled(learningSettings[field])){trace('ignored_disabled',field);continue;}
   else if(field==='relationship'){
    if(origin==='chat'&&learningFields.filter(name=>name in submitted).length>3){trace('rejected_limit',field);continue;}
    const cutoff=Math.max(0,...sources.map(e=>e.seq??0));
    const proposal=proposeRelationship(submitted.relationship,this.relationshipOptions(key,{
     rows:scope.relationshipImpressions,qq:source.qq,actual,visible:[...visible,...sourceRecords],visibleImpressions,visibleEpisodes,boundary,cutoff
    }));
    if(!proposal.candidate){trace(proposal.status,field);continue;}
    out.relationship=proposal.candidate;
    out.relationshipContext={boundary,cutoff};
   }
   if(out[field]||field==='concern'&&(out.closeConcern||out.agreement)){trace(origin==='lurking'&&(field==='relationship'||field==='concern')?'awaiting_save':'awaiting_send',field);accepted.push(field);continue;}
   if(field==='concern'&&concernStatus){trace(concernStatus,field);continue;}
   const v=submitted[field];let reason='rejected_format';
   const text=field==='concern'?v?.text:field==='feeling'?v?.reason:field==='opinion'?(v?.topic??'')+(v?.view??''):field==='habit'?v?.quote:field==='correction'?(v?.old??'')+(v?.replacement??''):'';
   if(typeof text==='string'&&!safe(text))reason='rejected_privacy';
   else if(['concern','habit','opinion','correction'].includes(field)&&typeof v?.quote==='string'&&!quoted(v.quote))reason='rejected_source';
   else if(field==='focus'&&Array.isArray(v?.anchors)&&v.anchors.some(id=>![...visible,...actual].some(s=>s.id===id)))reason='rejected_source';
   trace(reason,field);
  }
  if(Object.keys(out).length<=4)return null;
  Object.defineProperty(out,'_sourceRecords',{value:[...sourceRecords,...actual],enumerable:false});
  if(discussionReview)Object.defineProperty(out,'_discussionReview',{value:discussionReview,enumerable:false});
  Object.defineProperty(out,'_diagnostic',{value:{id:traceId,origin,fields:accepted,done:new Set()},enumerable:false});return out;
 }
 commit(p,{text='',store,confirmedReply}={}){
  const review=p?._discussionReview,meta=p?._diagnostic,sourceRecords=p?._sourceRecords??[],trace=(stage,field)=>{this.diagnostics?.record(stage,{id:meta?.id??p?.id,origin:meta?.origin??'chat',field});meta?.done.add(field);};
  if(!p)return false;
  if(!this.enabled()||this.data.seen.includes(p.id)){const reason=!this.enabled()?'ignored_disabled':'unchanged';settleDiscussionOutcomes(review,reason);for(const field of meta?.fields??[])trace(reason,field);return false;}
  const disabled=Object.entries(learningSettings).filter(([field,setting])=>field==='episode'?!this.episodesEnabled():!this.enabled(setting)).map(([field])=>field);
  p={...p};for(const field of disabled)delete p[field];
  if(disabled.includes('concern')){delete p.closeConcern;delete p.agreement;}
  if(p.focus?.requiresEvolution&&!this.enabled('topicEvolutionEnabled')){delete p.focus;disabled.push('focus');}
  if(disabled.includes('focus'))settleDiscussionOutcomes(review,'ignored_disabled');
  const rollback=structuredClone(this.data);
  if(p.focus?.discussion&&p.discussionCorrectionRevision!==this.corrections.revision(p.key,p.focus.participants)){delete p.focus;settleDiscussionOutcomes(review,'rejected_stale');trace('rejected_stale','focus');}
  const s=this.scope(p.key),at=this.now();this.data.seen=[...this.data.seen,p.id].slice(-512);
  let focusSaved=p.focus?commitTopic(s.topics,p.focus,{at,retentionDays:this.config().topicRetentionDays}):false;
  if(focusSaved){const t=s.topics.find(t=>t.id===p.focus.id)||s.topics.at(-1);if(t)t.correctionIds=this.corrections.ids(p.key,t.participants??[p.qq]);}
  const feedbackSaved=p.feedback?commitFeedback(this.data.feedback[p.key]?.posts??[],p.feedback):false;
  if(p.concern){p.concern.correctionIds=this.corrections.ids(p.key,[p.qq]);s.concerns=s.concerns.filter(c=>c.id!==p.concern.id&&at-c.at<30*DAY);s.concerns.push(p.concern);s.concerns=s.concerns.slice(-30);}
  if(p.closeConcern){
   const c=s.concerns.find(c=>c.id===p.closeConcern.id&&c.qq===p.qq);
   const ref=p.closeConcern.agreementSource;
   const closure=c?.agreement&&ref?agreementClosingSource(p.closeConcern.quote,[{...ref,journalRef:ref.ref}],{key:p.key,qq:p.qq,botQQ:c.agreement.botQQ,root:this.root,now:at,
    boundary:store?.contextBoundary?store.contextBoundary(p.key):p.closeConcern.agreementBoundary,corrections:this.corrections}):null;
   if(!c||c.agreement&&(!closure||c.status!=='open'||c.agreement.through!==p.closeConcern.agreementThrough)){delete p.closeConcern;trace('rejected_stale','concern');}
   else Object.assign(c,{status:p.closeConcern.status,closedAt:at,closingEvidence:p.closeConcern.evidence});
  }
  if(p.focus||p.concern){s.sourceRefs??={};const ids=new Set([...(p.focus?.anchors??[]),...(p.concern?.evidence??[])]);for(const e of sourceRecords)if(ids.has(e.id)&&!isForwarded(e)){const receipt=sourceReceipt(p.key,e);if(receipt)s.sourceRefs[e.id]=receipt;}const used=new Set([...s.topics.flatMap(t=>t.anchors),...s.concerns.filter(c=>c.status==='open'&&c.expires>at).flatMap(c=>c.evidence)]);s.sourceRefs=Object.fromEntries(Object.entries(s.sourceRefs).filter(([id])=>used.has(id)).slice(-96));}
  const habitResult=p.habit?commitHabit(this.data.habits[p.qq]??{},p.habit,{now:at,defaultDays:this.config().habitDefaultDays,observed:this.config().observedHabitsEnabled}):null;if(habitResult?.changed)this.data.habits[p.qq]=habitResult.value;
  if(p.feeling)s.feelings=[...s.feelings.filter(f=>at-f.at<12*HOUR),p.feeling].slice(-5);
  if(p.opinion)s.opinions=[p.opinion,...s.opinions.filter(o=>o.topic!==p.opinion.topic)].slice(0,8);
  if(p.opinion&&p.key.startsWith('group:'))this.data.opinions=[{...p.opinion,selectionEvidence:p.opinion.evidence.every(id=>sourceRecords.some(e=>e.id===id&&!e.private&&!e.confidential&&!isForwarded(e)))?{version:1,kind:'public-chat',source:crypto.createHash('sha256').update(p.id).digest('hex').slice(0,24)}:undefined},...this.data.opinions.filter(o=>o.topic!==p.opinion.topic)].slice(0,12);
  // Favorites are updated only from confirmed delivery records.
  const corrected=p.correction&&store?this.correct(store,p):false;
  if(corrected)trace('saved','correction');
  if(p.agreement){
   const {pending,options,id,priorThrough,days}=p.agreement;
   const boundary=store?.contextBoundary?store.contextBoundary(p.key):options.boundary;
   const agreement=sealAgreement(pending,{...options,boundary,now:at,root:this.root,key:p.key,qq:p.qq,corrections:this.corrections},{confirmedReply});
   const prior=s.concerns.find(row=>row.id===id&&row.qq===p.qq);
   const sameSource=s.concerns.find(row=>row.id!==id&&row.qq===p.qq&&row.agreement?.member?.id===agreement?.member.id);
   if(!agreement)trace('rejected_source','concern');
   else if(sameSource||s.concerns.some(row=>row.qq===p.qq&&row.text===pending.text&&row.status==='dropped')||prior&&(
    prior.status!=='open'||prior.agreement?.through!==priorThrough||
    (prior.agreement?.through??0)>=agreement.through||prior.agreement?.kind==='mutual'&&agreement.kind!=='mutual'
   ))trace('rejected_stale','concern');
   else{
    s.concerns=s.concerns.filter(row=>row.id!==id&&at-row.at<30*DAY);
    s.concerns.push({id,qq:p.qq,text:pending.text,at,status:'open',expires:at+Math.min(days,this.config().followupMaxDays)*DAY,
     evidence:[agreement.member.id],correctionIds:this.corrections.ids(p.key,[p.qq]),agreement});
    s.concerns=s.concerns.slice(-30);
   }
  }
  // J is a separate authority and may have advanced in this very commit. Do not
  // relabel the prior discussion with new correction IDs or roll J back.
  if(p.focus?.discussion&&p.discussionCorrectionRevision!==this.corrections.revision(p.key,p.focus.participants)){
   s.topics=structuredClone(rollback?.scopes[p.key]?.topics??[]);focusSaved=false;settleDiscussionOutcomes(review,'rejected_stale');trace('rejected_stale','focus');
  }
  if(p.repeat&&this.episodesEnabled()){
   // Remember only the secondary source ID so a later correction also retires
   // echoes of this duplicate. Do not renew the result, revision or retention.
   const {id,revision,receipt}=p.repeat;
   const event=readTopicSource(this.root,p.key,receipt,{botQQ:store?.botQQ});
   const row=s.sharedExperiences?.find(v=>v.id===id&&v.owner===p.qq&&v.revision===revision);
   const boundary=store?.contextBoundary?.(p.key)??p.repeat.boundary;
   if(row&&event?.qq===p.qq&&event.seq>row.through&&directText(event).trim()===row.result&&
      this.sharedExperienceOverview(p.key,{boundary,qq:p.qq}).some(v=>v.id===id&&v.state==='available')){
    row.duplicates=[...(row.duplicates??[]),{id:event.id,messageId:event.messageId}];
    this.rememberRetiredResults(p.key,[row],store);
    row.duplicates=row.duplicates.slice(-12);
   }
  }
  if(p.episode){
   const boundary=store?.contextBoundary?store.contextBoundary(p.key):p.episodeContext.boundary;
   const result=commitEpisode(s.sharedExperiences,p.episode,this.episodeOptions(p.key,{...p.episodeContext,boundary}));
   if(result.status==='saved'){
    this.rememberRetiredResults(p.key,[...(s.sharedExperiences??[]),p.episode.record],store);
    s.sharedExperiences=result.rows;
    const link=p.outcomeBinding, row=p.episode.record;
    if(link&&this.enabled('followupEnabled')){
     const c=s.concerns.find(c=>c.qq===p.qq&&c.id===link.id&&c.agreement?.through===link.through);
     const options={root:this.root,key:p.key,qq:p.qq,now:at,boundary,cutoff:row.through,corrections:this.corrections};
     if(c&&c.expires>at&&agreementAvailable(c,options)){
      if(link.finished&&c.status==='open'){
       Object.assign(c,{status:'resolved',closedAt:at,closingEvidence:[row.latest],closedByEpisode:row.id});
      }else if(link.incomplete&&c.status==='resolved'&&c.closedByEpisode===row.id){
       c.status='open';delete c.closedAt;delete c.closingEvidence;delete c.closedByEpisode;
      }
     }
    }
   }
   else trace(result.status,'episode');
  }
  if(p.relationship){
   const boundary=store?.contextBoundary?store.contextBoundary(p.key):p.relationshipContext.boundary;
   const options={...p.relationshipContext,boundary,qq:p.qq};
   const episodes=this.sharedExperienceOverview(p.key,options).filter(e=>e.state==='available');
   const result=commitRelationship(s.relationshipImpressions,p.relationship,this.relationshipOptions(p.key,{...options,episodes}));
   if(result.status==='saved')s.relationshipImpressions=result.rows;
   else trace(result.status,'relationship');
  }
  // Text rhythm is recorded separately from confirmed transport text, never from a proposal.
  // Global habits contain enums only; details and causes remain scoped.
  const entries=Object.entries(this.data.habits);if(entries.length>256)this.data.habits=Object.fromEntries(entries.sort((a,b)=>b[1].at-a[1].at).slice(0,256));
  try{
   this.save();
  }catch(error){
   this.data=rollback;
   settleDiscussionOutcomes(review,'save_failed');
   for(const field of meta?.fields??[])if(!meta.done.has(field))trace('save_failed',field);
   throw error;
  }
  settleDiscussionOutcomes(review,focusSaved&&p.focus?.discussion?'saved':'rejected_stale',{state:s.topics.find(t=>t.id===p.focus?.id)?.discussion});
  if(p.closeConcern){const closed=s.concerns.find(c=>c.id===p.closeConcern.id);if(closed&&!closed.agreement)this.eventSink?.concernChanged(p.key,closed,p.closeConcern,sourceRecords,meta?.origin??'chat');}for(const field of meta?.fields??[])if(!meta?.done.has(field))trace(disabled.includes(field)?'ignored_disabled':field==='habit'&&!habitResult?.changed||field==='correction'&&!corrected||field==='focus'&&!focusSaved||field==='feedback'&&!feedbackSaved?'unchanged':'saved',field);return true;
 }
 finishProposal(p){settleDiscussionOutcomes(p?._discussionReview,'not_saved');const m=p?._diagnostic;for(const field of m?.fields??[])if(!m.done.has(field)){this.diagnostics?.record('not_saved',{id:m.id,origin:m.origin,field});m.done.add(field);}}
 correct(store,p){return store.correctProfile?.(p.key,p.qq,p.correction,p.evidence,{revision:p.correctionRevision})??false;}
 view(key,qq,options={}){
  if(!this.enabled())return{};
  const s=this.scope(key),now=this.now(),config=this.config(),effective=q=>{return effectiveHabits(this.data.habits[q]??{},now,{observed:config.observedHabitsEnabled}).values;},habit=this.enabled('habitLearningEnabled')?effective(qq):{},labels={joy:'开心',tired:'有些疲倦',anticipation:'期待',disappointment:'有点失落',calm:'平静',touched:'被记挂的暖意',flustered:'有点慌乱'};
  const topics=this.topicSelection(key,{...(!Array.isArray(options)?options:{}),qq});
  const concerns=this.enabled('followupEnabled')?[...(options.agreements!==false?this.agreementCandidates(key,{...options,qq}):[]),...s.concerns.filter(c=>!c.agreement&&this.corrections.rowAllowed(key,c,[c.qq])&&(!qq||c.qq===qq)&&effective(c.qq).boundary!=='no_followup'&&c.status==='open'&&Math.min(c.expires,c.at+config.followupMaxDays*DAY)>now&&now-(c.lastAsked??c.at)>config.followupCooldownHours*HOUR).slice(-2)].slice(0,2):[];
  const opinions=options.includeSelfMaterials!==false&&this.enabled('interestOpinionsEnabled')
    ? [...s.opinions,...this.data.opinions].filter((o,i,a)=>a.findIndex(x=>x.topic===o.topic)===i)
    : [];
  const experiences=options.includeSelfMaterials!==false&&this.enabled('lifeExperienceEnabled')
    ? this.data.experiences.filter(e=>now-e.at<7*DAY)
    : [];
  const mentioned=typeof options.materialQuery==='string'?topicMatcher(options.materialQuery):null;
  const relatedOpinions=mentioned?opinions.filter(o=>mentioned(o.topic)):opinions;
  const relatedExperiences=mentioned?experiences.filter(e=>mentioned(e.title)||mentioned(e.activity)):experiences;
  if(opinions.length>Math.min(2,relatedOpinions.length))options.onUnselected?.('opinion');
  if(experiences.length>Math.min(2,relatedExperiences.length))options.onUnselected?.('experience');
  return{topics:topics.filter(t=>this.corrections.rowAllowed(key,{...t,text:t.topic+' '+(t.question??'')+' '+(t.result??'')},t.participants??(qq?[qq]:[]))).map(({id,revision,at,topic,question,status,result,anchors,participants,discussion})=>({id,revision,at,topic,question,status:status??'active',...(result?{result}:{}),anchors,participants,...(discussion?{discussion:discussionProjection(discussion,{root:this.root,key,corrections:this.corrections,cutoff:options.cutoff??Infinity})}:{})})),feedbackPosts:this.feedbackPosts(key,options),concerns,habits:{...habit,at:undefined},feelings:this.enabled('feelingMemoryEnabled')?s.feelings.filter(f=>now-f.at<Math.min(24,3*config.feelingHalfLifeHours)*HOUR).slice(-2).map(f=>({state:labels[f.label],reason:f.reason,strength:+Math.pow(.5,(now-f.at)/(config.feelingHalfLifeHours*HOUR)).toFixed(2)})):[],opinions:relatedOpinions.slice(0,2),favoriteMemes:Object.keys(s.favorites??{}).slice(0,2),recentDelivery:this.enabled('styleContinuityEnabled')?this.deliveryView(key,options.boundary).recent:[],recentExpression:this.enabled('styleContinuityEnabled')?expressionStats(options.boundary?s.patterns.filter(r=>r.at>options.boundary.at):s.patterns,qq,{now,hours:config.styleWindowHours}).model:[],experiences:relatedExperiences.slice(-2)};
 }
 agreementOverview(key,{qq,boundary,cutoff,query,replyToId}={}){
  if(!this.enabled('followupEnabled'))return [];
  const now=this.now(),config=this.config();
  return (this.data.scopes[key]?.concerns??[]).filter(row=>row.agreement&&(!qq||row.qq===qq))
   .filter(row=>query||replyToId?agreementMatches(row,query,replyToId):true)
   .filter(row=>agreementAvailable(row,{root:this.root,key,now,boundary,cutoff,corrections:this.corrections}))
   .slice(-12).reverse().map(row=>{
    const expires=Math.min(row.expires,row.at+config.followupMaxDays*DAY),boundary=this.habitView(row.qq).values.boundary;
    const status=row.status!=='open'?row.status:expires<=now?'expired':boundary==='no_followup'?'paused':'open';
    return {id:row.id,qq:row.qq,text:row.text,expires,status,evidence:row.evidence,agreementKind:row.agreement.kind};
   });
 }
 agreementCandidates(key,{qq,query='',replyToId,...options}={}){
  if(!qq||(!query&&!replyToId))return [];
  return this.agreementOverview(key,{...options,qq,query,replyToId}).filter(row=>row.status==='open').slice(0,2);
 }
 compact(key,qq){if(!this.enabled())return'';const v=this.view(key,qq);v.experiences=v.experiences.slice(-1);v.opinions=v.opinions.slice(0,1);v.recentExpression=v.recentExpression.slice(0,1);return JSON.stringify(v);}
 topicSelection(key,options={}){return this.enabled('topicMemoryEnabled')?rankTopics(this.scope(key).topics,{...options,now:this.now(),retentionDays:this.config().topicRetentionDays}):[];}
 anchorIds(key,options={}){return this.topicSelection(key,options).flatMap(t=>t.anchors).slice(0,this.config().contextFocusLimit);}
 recoverSources(key,ids,options={}){if(!this.enabled('topicMemoryEnabled')||!this.enabled('topicSourceRecallEnabled'))return[];return [...new Set(ids)].slice(0,this.config().contextFocusLimit).flatMap(id=>{const receipt=this.scope(key).sourceRefs?.[id],e=receipt?readTopicSource(this.root,key,receipt,options):null;return e?[e]:[];});}
 topicSourceView(key){const s=this.scope(key);return s.topics.slice(0,9).map(t=>({...t,discussion:discussionProjection(t.discussion,{root:this.root,key,corrections:this.corrections}),sourceCount:t.anchors.slice(0,4).filter(id=>s.sourceRefs?.[id]&&readTopicSource(this.root,key,s.sourceRefs[id])).length,anchorCount:t.anchors.length}));}
 noteAsked(key,ids){if(!this.enabled('followupEnabled'))return;const s=this.scope(key);for(const c of s.concerns)if(c.evidence.some(id=>(ids??[]).includes(id)))c.lastAsked=this.now();this.save();}
 noteExpression(key,text,{qq,id}={}){if(!this.enabled('styleContinuityEnabled'))return;const s=this.scope(key),at=this.now(),record=expressionRecord(text,{qq,id,at});if(!record||s.patterns.some(r=>r.id===record.id))return;s.patterns=[...s.patterns.filter(r=>r.version===2&&at-r.at<72*HOUR&&r.at<=at),record].slice(-12);this.save();}
 noteDelivery(key,row){if(!this.enabled('styleContinuityEnabled'))return;const s=this.scope(key),at=this.now(),id=hash(row.id);if(!row.channels?.length||(s.expressions??[]).some(r=>r.id===id))return;const channels=[...new Set(row.channels.filter(c=>['text','voice','meme'].includes(c)))];if(!channels.length)return;s.expressions=[...(s.expressions??[]).filter(r=>r.at<=at&&at-r.at<72*HOUR),{id,at,channels,origin:['reply','proactive','video'].includes(row.origin)?row.origin:'reply',...(row.style?{style:row.style}:{}),partial:row.partial===true}].slice(-12);if(channels.includes('meme')&&typeof row.memeId==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(row.memeId)){s.favorites??={};s.favorites[row.memeId]=(s.favorites[row.memeId]??0)+1;s.favorites=Object.fromEntries(Object.entries(s.favorites).sort((a,b)=>b[1]-a[1]).slice(0,12));}this.save();}
 deliveryView(key,boundary){const rows=(this.scope(key).expressions??[]).filter(r=>(!boundary||r.at>boundary.at)&&r.at<=this.now()&&this.now()-r.at<this.config().styleWindowHours*HOUR);return{turns:rows.length,text:rows.filter(r=>r.channels.includes('text')).length,voice:rows.filter(r=>r.channels.includes('voice')).length,meme:rows.filter(r=>r.channels.includes('meme')).length,partial:rows.filter(r=>r.partial).length,recent:rows.slice(-3).map(({channels,style})=>({channels,...(style?{style}:{})}))};}
 habitView(qq){return effectiveHabits(this.data.habits[qq]??{},this.now(),{observed:this.config().observedHabitsEnabled});}
 rhythmView(key,qq){return expressionStats(this.scope(key).patterns,qq,{now:this.now(),hours:this.config().styleWindowHours}).summary;}

 engage(key,messageId){if(!this.enabled('feedbackAdaptiveEnabled')||!messageId)return;const f=this.data.feedback[key];if(!f)return;for(const p of f.posts)if(p.engaged===null&&this.now()<=p.until&&p.messageIds.includes(String(messageId))){p.engaged=true;p.outcome='answered';}this.save();}
 observeFeedback(key,event){if(this.enabled('feedbackAdaptiveEnabled')&&observeFeedback(this.data.feedback[key]?.posts??[],event))this.save();}
 feedbackPosts(key,options={}){return this.enabled('feedbackAdaptiveEnabled')?feedbackCandidates(this.data.feedback[key]?.posts??[],this.now(),options):[];}
 // Existing recap call supplies simulated experience details once. Video claims
 // must still come from actual video evidence, never this simulation path.
 applyExperiences(rows,events){
  if(!this.enabled('lifeExperienceEnabled'))return;
  const before=this.data.experiences,added=[];
  for(const v of(Array.isArray(rows)?rows:[]).slice(0,2)){
   if(!fields(v,['event','detail','next'])||!clean(v.detail,90)||!safe(v.detail)||v.next&&!clean(v.next,60))continue;
   const e=events.find(e=>(e.event??e.id)===v.event&&e.type==='completed'&&!/视频|动画|电影|纪录片|看剧/.test(e.activity));
   if(!e||before.some(x=>x.event===v.event)||added.some(x=>x.event===v.event))continue;
   added.push({event:v.event,activity:e.activity,title:e.title??'',detail:v.detail,next:v.next??'',at:this.now()});
  }
  if(!added.length)return;
  this.data.experiences=[...before,...added].slice(-24);
  try{
   this.save();
  }catch(error){
   this.data.experiences=before;
   throw error;
  }
  for(const experience of added)this.eventSink?.experienceAdded(experience);
 }
 feedback(key,tail){
  if(!this.enabled('feedbackAdaptiveEnabled'))return 1;
  const f=this.data.feedback[key];if(!f)return 1;
  const before=JSON.stringify(f.posts);f.posts=settleFeedback(f.posts,this.now());if(JSON.stringify(f.posts)!==before)this.save();
  return feedbackSummary(f.posts,this.config(),this.now()).factor;
 }
 allowOpportunity(key,id){return feedbackAllows(key,id,this.feedback(key));}
 noteProactive(key,{messageIds=[],evidence=[],text='',through=0,origin='scheduled'}={}){
  if(!this.enabled('feedbackAdaptiveEnabled'))return;
  const p=newFeedbackPost({at:this.now(),messageIds,evidence,text,through,origin,windowMinutes:this.config().feedbackWindowMinutes});if(!p)return;
  const f=this.data.feedback[key]??={posts:[]};if(f.posts.some(x=>x.messageIds?.some(id=>p.messageIds.includes(id))))return;f.posts=settleFeedback([...f.posts,p],this.now());this.save();
 }
 wakeOpportunity(key,row,events){
  if(!this.enabled('eventProactiveEnabled'))return false;
  const now=this.now(),slot=row.slots.find(s=>s.status==='pending'&&s.at>now&&s.at-now<30*60000&&!s.eventWake);
  if(!slot)return false;
  const event=events.filter(e=>e.status==='completed'&&e.end<=now&&now-e.end<30*60000&&(!/视频|动画|电影|纪录片|看剧/.test(e.activity)||e.video?.status==='processed')).sort((a,b)=>b.end-a.end)[0];
  if(!event)return false;
  // Move an existing opportunity within its original half hour only; never add quota.
  const floor=Math.floor(slot.at/(30*60000))*30*60000,at=Math.max(now+20000,floor);
  if(at>=slot.at||at>=floor+30*60000)return false;
  slot.originalAt=slot.at;slot.at=at;slot.eventWake=event.id;slot.description='刚完成的活动有新感受才分享，也可以不说';return true;
 }
}

export function stripSocialState(value){
 // Companion state lives inside social_effect; this also removes accidental standalone
 // state blocks so malformed metadata can never be spoken or sent as chat text.
 return String(value).replace(/<social_state>[\s\S]*?(?:<\/social_state>|$)/gi,'').trim();
}
