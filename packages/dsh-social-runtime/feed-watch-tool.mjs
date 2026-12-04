import { delegationSource, durationMinutes, reminderSchema, scheduleFor } from './reminder-tool.mjs';
import {discoverWatch,chooseWatch} from './feed-watch-discovery.mjs';
import { outsideWatchUrls, watchCreateSource } from './feed-watch-chat-source.mjs';
import { canonicalBiliSpace } from './bili-upload-reader.mjs';
import { loadControls } from './controls.mjs';
import { plannerClarification,savedPlannerReply } from './planner-voice.mjs';
import {validPageCondition,pageConditionLabel,watchErrorReason} from './page-watch.mjs';
import { normalizeReminderSchedule, reminderOccurrence, formatReminderTime } from './reminder-schedule.mjs';

const str=(maxLength,description)=>({type:'string',maxLength,description});
const actions=['discover','choose','create','list','status','reschedule','pause','resume','cancel'];
const modeNames={changes:'有变化再通知',digest:'定时汇总',query:'仅供查询'};
const resultNames={pending:'等待首次核查',baseline:'已建立基线',unchanged:'已查无变化',added:'发现新增',revised:'发现条目修订',mixed:'发现新增和修订',failed:'最近检查失败',review:'旧版本重新出现，待核对'};
export const feedWatchSchema={type:'object',description:'feedWatch 是一个对象；action、evidence、condition 都在此对象内。处理本会话本人委托或查询的来源。',additionalProperties:false,required:['action','evidence'],properties:{
  action:{type:'string',enum:actions},evidence:str(40,'当前发言者直接委托或询问的 QQ 消息 ID'),
  url:str(1800,'本人指定的公开订阅、B站空间或要核查状态的网页。本人给了两个网页时省略 url，由程序从本条消息读取。刚发过链接也可省略；只有名称时用 discover 搜候选。'),
  locations:{type:'array',maxItems:2,items:str(24,'本人提到的候选城市或地区，逐字摘取')},
  topic:str(72,'discover 专用。只摘取本人说的公开活动、比赛或项目名称，保留用户给的届次或地点，不含私人信息。choose 只传 action 和本条选择的 evidence，程序按本人原话选。'),
  condition:{type:'object',additionalProperties:false,required:['kind'],properties:{kind:{type:'string',enum:['registration','text','updates','fact']},text:str(160,'fact 填本人说的完整事实条件（保留对象、范围和门槛）；text 填本人指定的整行文字；updates 可选，仅填本人要求限定的关键词')},description:'网页开放报名用 registration；用户明确指定要等的页面文字用 text。等某个事实成立或发生特定变化用 fact。官网正文有更新用 updates，比赛的「赛程有更新」用 updates 并填 text=赛程。明确要软件订阅条目时省略。'},
  biliScope:{type:'string',enum:['uploads','other'],description:'按用户要关注的对象判断。只关心 UP 主公开新投稿填 uploads，含其他内容或附加操作填 other 以便说明。动态页可指作者。'},
  target:str(150,'从本次发言摘取本人所指的编号、网址、关注对象或页面类型（如「报名页」）。本人只说「这条」时省略。'),
  page:{type:'integer',minimum:1,maximum:100,description:'清单每页 8 项'},
  mode:{type:'string',enum:Object.keys(modeNames)},modeWords:str(100,'逐字摘取通知要求；未指定时仅供查询'),
  intervalMinutes:{type:'integer',minimum:15,maximum:10080},intervalWords:str(80,'逐字摘取核查周期；默认每60分钟'),
  checkSchedule:{...reminderSchema.properties.schedule,description:'按指定当地时点查看来源（每天、工作日、每周、单次），与发送汇总的 schedule 分开。'},
  checkWords:str(100,'逐字摘取本人指定的检查时点和频率'),
  filter:{type:'string',enum:['all','stable']},filterWords:str(80,'逐字摘取只看正式版或改为全部的要求'),
  titleContains:str(80,'标题须包含的字面文字，须由本人指定'), titleWords:str(100,'本人指定标题筛选的原话'),
  schedule:reminderSchema.properties.schedule,timeWords:reminderSchema.properties.timeWords,zoneWords:reminderSchema.properties.zoneWords,
  endSchedule:reminderSchema.properties.schedule,endWords:str(100,'本人指定的截止日期和时间，用单次日历描述'),
  reaction:str(56,'create 时只写对朋友所提话题的一点个人反应，也可只应一声。注意力放在对方想等的东西上。检查、通知与任何时间承诺由手账另写。'),
  wording:str(36,'可选，通知附语。写一句符合角色的简短反应，不预判未读条目的内容。')
}};

const policyKeys=['mode','modeWords','intervalMinutes','intervalWords','checkSchedule','checkWords','filter','filterWords','titleContains','titleWords','schedule','timeWords','zoneWords','endSchedule','endWords'];
const direct=(text,max)=>typeof text==='string' && text.length>0 && text.length<=max && text===text.trim() && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text);
const literal=(words,part)=>direct(part,160) && words.includes(part);
const intent={
  create:/关注|订阅|监测|监控|关注|跟踪|跟进|追踪|帮我盯|盯(?:住|着|一下|这个)|留意|(?:有|每次|一旦|每当).{0,12}(?:更新|投稿|新视频|新版本|新内容|变化).{0,12}(?:告|报|通知|叫|提醒)|subscribe|monitor|keep an eye/iu,
  reschedule:/改|调|换|变更|改为|变成|change|update/iu,
  pause:/暂停|先停|先歇|暂缓|pause/iu,
  resume:/恢复|继续(?:查|看|关注|订阅|盯|跟踪)|重新(?:启用|订阅)|resume/iu,
  cancel:/取关|退订|取消|删除|撤销|停止关注|别再(?:盯|关注|查)|unsubscribe|cancel/iu
};
const registrationWords=/(?:开放|开通|开始)(?:观众)?(?:报名|预登记|登记|注册)|(?:报名|预登记|注册)(?:通道|入口)?(?:已|一)?(?:开放|开通|开始)/u;
const literalPageWords=/网页|页面|正文/u;
const updatesWords=/(?:正文|官网|网站|网页|页面|信息|公告|通知|赛程|赛事|活动|消息|动态|结果|成绩).{0,12}(?:有变|变更|新增|更新)|(?:新(?:的)?(?:公告|赛程|消息|动态)|(?:新增|更新)(?:的)?(?:正文|公告|赛程))/u;
const notifyWords=/告诉我|提醒我|通知我|跟我说|叫我/u;
function pageRequest(words){
  return notifyWords.test(words)&&(/(?:就|才|时|了|再)\s*(?:告诉我|提醒我|通知我|跟我说|叫我)/u.test(words)||/等|如果|若|一旦|只在|只有|变(?:更|了|动)|改(?:期|到|为)|换(?:了|到|成)|低于|高于/u.test(words)||updatesWords.test(words)||registrationWords.test(words)||literalPageWords.test(words)&&/出现|显示|写着/u.test(words));
}
function permitsAction(words,action) {
  const own=outsideWatchUrls(words).replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"/gu,' ');
  if (!intent[action])return /冲突|矛盾|不一致|哪两处|原文|报名|展会|网页|页面|打不开|没查到|检查失败|关注|订阅|委托|rss|atom|更新|更了(?:什么|啥|没)|有新(?:稿|投稿|视频)|变化|查得怎样|[?？]|fw_[a-f\d]{20}/iu.test(own);
  const command=action==='create'?own.replace(/订阅源/gu,'来源'):own;
  if (action==='create' && /(?:别|不(?:必|需(?:要)?|想|要|用)|请勿|先别|暂不).{0,12}(?:盯|留意|关注|订阅|跟踪|追踪|监测|监控)|(?:举例|假如我说|有人说|他说|她说).{0,16}(?:每次|每当)/u.test(command))return false;
  if(action==='create' && pageRequest(command) && /举例|举个例|假设|假如|他说|她说|有人说|不用|不要|不必|请勿|先别|别再/u.test(command))return false;
  if (!(intent[action].test(command)||action==='create'&&pageRequest(command)) || /(?:如何|怎么|能否介绍).{0,10}(?:关注|订阅)|(?:假设|假如我说|举(?:个)?例|有人说|他说|她说|不要|不必|请勿|暂不|不用|不需要|别再?|先别)\s*(?:再|帮我|给我)?(?:.{0,6})(?:关注|订阅|盯|取消|暂停|恢复|改|跟踪|追踪|监测|监控)|(?:do not|don't)\s+(?:subscribe|cancel|monitor|pause|resume)/iu.test(own)) {
    return action==='cancel' && /^(?:请)?别再(?:盯|关注|查)/u.test(own);
  }
  return action!=='create' || !(intent.cancel.test(own)||intent.pause.test(own)||intent.resume.test(own)||
    /(?:查看|列出|查一下|检查).{0,10}(?:我的|已订阅|已关注)|(?:我有|已有|我的|我已).{0,8}(?:订阅|关注).{0,10}(?:有啥|哪些|怎么样|怎样|进展|进度|更新|了[吗没])/u.test(own));
}
const ruleNames={daily:'每天',weekdays:'工作日（周一至周五）'};
function scheduleLabel(s) {
  if (!s) return '';
  const rule=s.kind==='weekly'?'每周'+'一二三四五六日'[s.weekday-1]:s.kind==='once'?s.date:ruleNames[s.kind];
  return rule+' '+s.time+'（'+s.timeZone+'）';
}
function elapsedMinutes(words) {
  const interval=words.trim().replace(/(?:看|查(?:看)?|检查|核查)(?:一(?:次|眼|下))?$/u,'').trim();
  if (/^(?:每|每隔)(?:个)?小时$/u.test(interval))return 60;
  if (/^每[天日]$/u.test(interval))return 1440;
  if (interval==='每周')return 10080;
  return durationMinutes(words);
}
const modeIntent={changes:/更新|投稿|新视频|变化|有新|一有|立即|提醒我|通知|告诉我|changes/iu,digest:/汇总|集中|汇报|小结|整理|digest/iu,query:/查询|等我问|我问|只记|不(?:用|要)?(?:发|主动|通知)|query/iu};
function changesRequested(words) {
  return /(?:每当|每次|一旦|一有|只要|有|发(?:了|布)?).{0,14}(?:更新|新(?:投稿|视频|作品|条目)|变化|投稿).{0,12}(?:提醒我|通知我|告诉我|跟我说|叫我)|(?:更新|上传|发布)(?:新)?(?:视频|投稿)(?:时|后|了|就).{0,5}(?:提醒我|通知我|告诉我|跟我说)/u.test(words) &&
    !/(?:不|别)(?:用|必|要)?(?:再|主动)?(?:提醒|通知|告诉|跟我说)/u.test(words);
}
function readPolicy(a,words,zone,old,sourceAt,biliUploads) {
  const patch={};
  if (a.mode!==undefined) {
    if (!Object.hasOwn(modeNames,a.mode) || !literal(words,a.modeWords) || !modeIntent[a.mode].test(a.modeWords)) return null;
    if (a.mode!=='query' && /仅供查询|只(?:供)?查询|等我问|别(?:发|通知)|不(?:要|用)?(?:主动|通知|推送|发给我)/u.test(words)) return null;
    patch.mode=a.mode;
  } else if (!old) {
    const request=outsideWatchUrls(words);
    if (a.schedule || /(?:每天|每日|每周|定时|定期|集中).{0,18}(?:汇总|汇报|小结)|(?:发|给我|想要).{0,5}(?:汇总|小结)/u.test(request))return null;
    patch.mode=(changesRequested(request)||pageRequest(request)||notifyWords.test(request)&&updatesWords.test(request)) && !modeIntent.query.test(request)?'changes':'query';
  }
  if (a.intervalMinutes!==undefined) {
    if(a.checkSchedule)return null;
    if (!literal(words,a.intervalWords) || elapsedMinutes(a.intervalWords)!==a.intervalMinutes || a.intervalMinutes<15 || a.intervalMinutes>10080) return null;
    patch.intervalMinutes=a.intervalMinutes;
    if(old?.checkSchedule)patch.checkSchedule=null;
  } else if (!old) patch.intervalMinutes=60;
  if(a.checkSchedule!==undefined || a.checkWords!==undefined){
    const s=scheduleFor({schedule:a.checkSchedule,timeWords:a.checkWords??(!a.schedule && /查|看|核对/u.test(a.timeWords??'')?a.timeWords:undefined),zoneWords:a.zoneWords},words,old?.checkSchedule?.timeZone??zone,old?.checkSchedule,sourceAt);
    if(!s || !normalizeReminderSchedule(s))return null;
    patch.checkSchedule=s;
  } else if(/(?:每[天日]|每(?:个)?(?:周|星期)[一二三四五六日天]|工作日)[^，。；,;\n]{0,12}(?:点|时|:\d\d)[^，。；,;\n]{0,10}(?:看|检查|查一次|核查)/u.test(words))return null;
  if (a.filter!==undefined) {
    if (!['stable','all'].includes(a.filter))return null;
    if ((a.filter==='stable' || old?.filter==='stable') && (!literal(words,a.filterWords) ||
        !(a.filter==='stable'?/正式|稳定|stable/iu:/全部|所有|不限|all/iu).test(a.filterWords)))return null;
    patch.filter=a.filter;
  } else if (!old) patch.filter='all';
  if ((patch.filter??old?.filter)!=='stable' && /只.{0,8}(?:正式|稳定)版/u.test(words) &&
      !(a.titleContains && literal(words,a.titleWords) && a.titleWords.includes(a.titleContains) && /标题/u.test(a.titleWords)))return null;
  if (a.titleContains!==undefined) {
    if (!direct(a.titleContains,80) || !literal(words,a.titleWords) || !a.titleWords.includes(a.titleContains)) return null;
    patch.titleContains=a.titleContains;
  }
  // Check explicit restrictive clauses in the original request. A model
  // omitting a deadline or unsupported filter cannot widen the delegation.
  if (/(?:截至|截止|到[^，。；\n]{1,30}为止)/u.test(words.replace(/(?:截至|截止)(?:时间|日期|日)(?=.{0,8}(?:改|变|推迟|提前))/gu,'')) && !a.endWords) return null;
  const clauses=words.match(/只(?:要|看|报|跟踪|关注|通知|订阅|收集)[^\s，。；,;]{1,80}/gu)??[];
  for (const clause of clauses) {
    const focus=clause.replace(/^只(?:要|看|报|跟踪|关注|通知)/u,'').split(/就(?:提醒|通知|告诉)/u)[0];
    if(a.condition?.kind==='fact' && focus && a.condition.text.includes(focus))continue;
    if (/(?:正式|稳定)版/u.test(clause) && (patch.filter??old?.filter)==='stable') continue;
    if (patch.titleContains && clause.includes(patch.titleContains))continue;
    if (/仅供查询|只供查询|我问|有(?:新|更新|变化)/u.test(clause))continue;
    if (biliUploads && /^(?:只(?:看|报|关注|跟踪|通知)(?:(?:这位|这个)?up主|[他她])?的?(?:公开)?(?:新)?(?:视频(?:投稿)?|投稿)(?:更新)?[呀吧啊]?|只要(?:[他她])?(?:更新|发布|上传)(?:了|的)?(?:新)?(?:视频|投稿)(?:时|就)?(?:提醒我|通知我|告诉我))$/iu.test(clause))continue;
    return null;
  }
  if (a.schedule!==undefined) {
    if ((patch.mode??old?.mode)!=='digest' || a.schedule?.kind==='once')return null;
    patch.schedule=scheduleFor(a,words,old?.schedule?.timeZone??zone,old?.schedule,sourceAt);
    if (!patch.schedule)return null;
  }
  if ((patch.mode??old?.mode)==='digest' && !patch.schedule && !old?.schedule)return null;
  if (a.endSchedule!==undefined || a.endWords!==undefined) {
    if (a.endSchedule?.kind!=='once' || !literal(words,a.endWords))return null;
    const end=scheduleFor({schedule:a.endSchedule,timeWords:a.endWords,zoneWords:a.zoneWords},words,zone,null,sourceAt);
    if (!end || !normalizeReminderSchedule(end)) return null;
    patch.endAt=reminderOccurrence(end,sourceAt);
    if (patch.endAt===null)return null;
  }
  return patch;
}
function requestedCondition(a,words,isBili){
  const instruction=outsideWatchUrls(words),own=instruction.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,' ');
  const condition=a.condition??(!isBili&&registrationWords.test(own)?{kind:'registration'}:null);
  const only=own.match(/(?:只有|只在)([^，。]{1,100}?)才(?:提醒|通知|告诉)/u)?.[1];
  if(!isBili && only && (condition?.kind!=='fact'||!condition.text?.includes(only)))return {status:'page_condition_needed'};
  if(!condition)return (literalPageWords.test(own)||pageRequest(own))&&!isBili&&!/rss|atom|订阅源|发版订阅/iu.test(own)?{status:'page_condition_needed'}:{condition:null};
  if(condition.kind==='fact'&&condition.also!==undefined)return {status:'invalid_policy'};
  if(isBili || !validPageCondition(condition))return {status:'invalid_policy'};
  if(condition.kind==='registration'&&!registrationWords.test(own))return {status:'invalid_policy'};
  if(condition.kind==='text'&&!(literalPageWords.test(own)&&/出现|显示|写着/u.test(own)&&literal(instruction,condition.text)))return {status:'invalid_policy'};
  if(condition.kind==='updates'){
    if(condition.text && !literal(instruction,condition.text))return {status:'invalid_policy'};
    if(!updatesWords.test(own) && !(condition.text && own.includes(condition.text) && /更新|新增|变化/u.test(own)))return {status:'page_condition_needed'};
    const restricted=own.match(/(公告|赛程|成绩|结果|名单)(?:有|一有|发生)?(?:更新|变化|变更)/u)?.[1];
    if(restricted && (!condition.text || !condition.text.includes(restricted)))return {status:'invalid_policy'};
  }
  if(condition.kind==='fact'){
    // The model selects the kind; the speaker's own sentence defines the subject and limits.
    // Retain wording across clauses, even when the tool paraphrases or drops the subject.
    const text=instruction.trim().replace(/^(?:(?:请|麻烦)?(?:帮我|替我)?(?:持续)?(?:关注|监测|追踪|跟踪)|(?:帮我|替我)盯着)\s*/u,'')
      .replace(/^(?:这项安排|这两处公告)[，,]\s*/u,'').replace(/[。！？!？\s]+$/u,'')
      .replace(/(?:就|才|时|了)?(?:告诉我|提醒我|通知我|跟我说|叫我)$/u,'').trim();
    if(!validPageCondition({kind:'fact',text}) || !literal(instruction,condition.text) && !pageRequest(own))return {status:'page_condition_needed'};
    return {condition:{kind:'fact',text}};
  }
  return {condition};
}
// Bind a simple cancellation to the object named in the speaker's own command.
// A URL inferred from history can corroborate that object, but cannot break a tie.
function cancellationObject(words) {
  if(/假设|假如|举例|有人说|他说|她说|如果|先别|不要|别动|不用|[？?]/u.test(words))return null;
  const match=/^(?:[\p{L}\p{N}·]{1,12}[，,]\s*)?(?:请|麻烦)?(?:帮我|替我)?(?:取消|取关|退订|停止关注)\s*(?:对)?(.+?)[。！!]?$/u.exec(words.trim());
  if(!match)return null;
  const object=match[1].replace(/^(?:这|那)(?:条|个|项|份)/u,'').replace(/(?:的)?(?:关注|订阅)$/u,'').trim();
  if(!direct(object,150)||/[，,。！？!？、；;“”「」]/u.test(object))return null;
  return object;
}
function targetMatches(task,target,asksRegistration=false) {
  if(task.id===target || task.url.includes(target) || task.sourceTitle?.includes(target) ||
     task.sourceTopic?.includes(target) || task.condition?.text?.includes(target))return true;
  if(/^(?:这个|那个)?(?:展会报名页|报名页|报名)$/u.test(target))
    return task.condition?.kind==='registration'||Boolean(task.condition?.text?.includes('报名'));
  return Boolean(task.condition && /^(?:这个|那个)?(?:展会|网页|页面)$/u.test(target) &&
    (!asksRegistration || task.condition.kind==='registration' || task.condition.text?.includes('报名')));
}

function brief(task) {
  const {id,url,status,mode,intervalMinutes,filter,titleContains,lastCheckAt,lastSuccessAt,lastResult,lastError,scope}=task;
  const zone=task.checkSchedule?.timeZone??task.schedule?.timeZone??'Asia/Hong_Kong';
  return {id,url,sourceTitle:task.sourceTitle??null,sourceTopic:task.sourceTopic??null,...(task.condition?{lastAttempt:task.lastCheckAt?formatReminderTime(task.lastCheckAt,zone):null,lastSuccess:task.lastSuccessAt?formatReminderTime(task.lastSuccessAt,zone):null,nextCheck:task.nextCheckAt?formatReminderTime(task.nextCheckAt,zone):null}:{}),sourceKind:task.sourceKind,...(task.condition?{condition:pageConditionLabel(task.condition),lastConfirmedState:task.pageState==='confirmed'?'已有原文核实':task.pageState==='reading'?'已读取正文':task.pageState==='met'?'条件已成立':task.pageState==='waiting'?'条件尚未满足':'尚未取得依据',pageEvidence:task.pageEvidence??null,...(task.condition.kind==='fact'?{lastConfirmedFact:task.factRecord?.confirmed??null,conflictingNotices:task.factRecord?.conflict??[],conflictCheckedAt:task.factRecord?.conflictAt??null}: {})}:{}),failureReason:watchErrorReason(lastError),status,mode:modeNames[mode],schedule:scheduleLabel(task.schedule),checkSchedule:scheduleLabel(task.checkSchedule),intervalMinutes:task.checkSchedule?null:intervalMinutes,filter,
    titleContains,endAt:task.endAt,nextCheckAt:task.nextCheckAt,nextDigestAt:task.nextDigestAt,scope,
    lastCheckAt,lastSuccessAt,lastResult:resultNames[lastResult]??lastResult,lastError,pendingReviewCount:task.pendingReviewCount,reviewTitles:task.reviewTitles,
    lastDelivery:task.lastDelivery?.outcome??null};
}
const notes={topic_needed:'你想盯哪个活动、比赛或项目？发我它的名字就行。',search_failed:'这次联网搜索失败了。可以稍后再试，也可以发你认得的官网链接。',no_sources:'没找到能打开并核对名称的来源。可以补上城市、主办方或届次，再找一次。',choice_expired:'原会话里没有有效的候选清单了。告诉我想关注的名字，我再找一次。',choice_closed:'这次选择已经处理过了。要换来源，请重新告诉我想关注什么。',choice_dismissed:'已收起这些候选，没有建立关注。',choice_unclear:'请在原会话回复要选的编号。',invalid_input:'这次没改动手账。你想关注哪个来源，怎么提醒你？',invalid_policy:'这次没记上，你希望我什么时候查、发现什么变化再告诉你？',
  not_found:'当前会话中没有找到你的这项关注。',selection_needed:'请指定要操作的关注编号或来源网址。',disabled:'持续关注已在控制台关闭。',
  explicit_request_needed:'这次还没改动关注。你是想接着改上一项，还是想添一项新的？',source_unavailable:'我没对上这次委托的原消息，手账还是原样。',
  invalid_url:'把要关注的公开 HTTPS 链接发给我吧，可以是报名页、软件发版订阅或 UP 主空间。',storage_unavailable:'关注记录暂时无法核对。',
  page_condition_needed:'具体要等什么？可以说「正赛改期就告诉我」，也可以说「官网正文有更新就告诉我」「赛程有更新告诉我」，或指定网页要出现的整行文字。',
  bili_source_needed:'把这位 UP 主的 B 站空间链接或标明的 UID 发给我，就能指定要关注谁的新视频投稿。',
  bili_uploads_only:'目前能持续关注这位 UP 主公开发布的新视频。你想只关注新投稿吗？',
  bili_filter_unavailable:'UP 投稿列表可以按标题中出现的文字筛选；它没有可供核对的正式版标签。你想用哪个标题条件？',
  stale_revision:'关注刚发生变更，请先查看新安排。',limit:'关注清单已满，请先取消不用的任务。'};
async function operate(rt,key,a,signal,readSource,agent) {
  if (!a || !actions.includes(a.action) || !direct(a.evidence,40))return {status:'invalid_input'};
  const allowed=['evidence','action',...(a.action==='discover'?['topic','locations','condition',...policyKeys]:a.action==='choose'?[]:a.action==='create'?['url','condition','biliScope','wording','reaction',...policyKeys]:a.action==='reschedule'?['target',...policyKeys]:a.action==='list'?['page']:['target'])];
  if (Object.keys(a).some(k=>!allowed.includes(k)) || a.target!==undefined&&!direct(a.target,150) ||
      a.biliScope!==undefined&&!['uploads','other'].includes(a.biliScope) || a.page!==undefined&&(!Number.isInteger(a.page)||a.page<1||a.page>100))return {status:'invalid_input'};
  let authority=delegationSource(rt,key,a.evidence,signal,readSource);
  if (authority.status)return authority;
  if(['create','reschedule'].includes(a.action) && /^(?:可以吗|行吗|好吗|好不好)[？?。！!\s]*$/u.test(authority.words)){
    const preceding=rt.store.recent(key,12).filter(row=>row.direction==='in' && row.seq<authority.request.seq).at(-1);
    if(preceding?.qq===authority.actor.owner && authority.pending.sources?.some(row=>row.id===preceding.id)){
      const candidate=delegationSource(rt,key,preceding.id,signal,readSource);
      if(!candidate.status && (permitsAction(candidate.words,'create') || permitsAction(candidate.words,'reschedule')))authority=candidate;
    }
  }
  const {pending,actor,request,src}=authority, store=rt.feedWatches;
  let words=authority.words, source;
  if(a.condition!==undefined&&!validPageCondition(a.condition))return {status:'invalid_policy'};
  if (!store || !words || words.length>3000)return {status:'explicit_request_needed'};
  if(['discover','choose'].includes(a.action)){
    const enabled=()=>(loadControls(rt.cfg.adminRoot)??rt.cfg.controls)?.remindersEnabled!==false;
    if(!enabled())return {status:'disabled'};
    if(request.private||request.confidential||pending.reminderSaved)return {status:'unavailable_for_turn'};
    if(a.action==='choose'){
      const result=chooseWatch(rt,key,authority,readSource);
      if(!result.task)return result;
      return watchReceipt(rt,key,pending,'create',result);
    }
    if(!permitsAction(words,'create'))return {status:'explicit_request_needed'};
    let resolved=requestedCondition(a,words,false);
    const simple=direct(a.topic,72)&&words.includes(a.topic)&&/^(?:请|麻烦|帮我|给我|替我|持续|一下|关注|监测|追踪|跟踪|留意|盯着|盯住|下|吧|呀|啊|的|官网|网站|动态|更新|有|就|告诉我|通知我|提醒我|[\s，,。！!《》「」])*$/u.test(words.replace(a.topic,''));
    if((simple || !resolved.status) && (!a.condition||simple&&a.condition.kind==='updates'&&!a.condition.text) && (simple||updatesWords.test(words)) && !/赛程|成绩|名单|报名|指定文字|订阅源|发版订阅|RSS|Atom/iu.test(words.replace(a.topic,'')))resolved={condition:{kind:'updates'}};
    if(resolved.status)return resolved;
    if(!resolved.condition && !/RSS|Atom|订阅源|软件发版订阅/iu.test(words))return {status:'page_condition_needed'};
    const policy=readPolicy(a,words,rt.life?.profile?.timeZone??'Asia/Hong_Kong',null,src.at,false);
    if(!policy)return {status:'invalid_policy'};
    if(['updates','fact'].includes(resolved.condition?.kind) && !a.mode && notifyWords.test(words) && !modeIntent.query.test(words))policy.mode='changes';
    const current=()=>rt.active.get(key)===pending && !signal?.aborted && enabled() && !delegationSource(rt,key,a.evidence,signal,readSource).status;
    return discoverWatch(rt,key,authority,a.topic,{...policy,condition:resolved.condition},{agent,signal},current,a.locations);
  }
  // A prior failed creation has no row to reschedule. Only a new explicit
  // request about the immediately preceding verified source can create one.
  let amendment;
  if(['create','reschedule'].includes(a.action) && !a.target && a.checkSchedule && changesRequested(words) && permitsAction(words,'reschedule')){
    const previous=watchCreateSource(rt,key,authority,{},readSource,value=>permitsAction(value,'create'));
    if(previous.url && canonicalBiliSpace(previous.url)){
      const same=store.list(actor).filter(task=>task.url===previous.url);
      const live=same.filter(task=>['active','paused'].includes(task.status));
      if(live.length>1)return {status:'selection_needed',items:live.slice(0,8).map(brief)};
      if(!same.length)a={...a,action:'create'};
      else if(live.length===1){amendment=live[0].id;a={...a,action:'reschedule'};}
      else return {status:'not_found'};
    }
  }
  if (a.action==='create') {
    source=watchCreateSource(rt,key,authority,a,readSource,value=>permitsAction(value,'create'));
    if(source.status)return source;
    words=source.words;
  }else if(!permitsAction(words,a.action))return {status:'explicit_request_needed'};
  if (['create','resume','reschedule'].includes(a.action)) {
    // The console commits synchronously. Its saved value already applies even
    // while DSH's next settings refresh is pending.
    const controls=loadControls(rt.cfg.adminRoot) ?? rt.cfg.controls;
    if (controls?.remindersEnabled===false) return {status:'disabled'};
  }
  const listing=a.action==='list', reading=listing||a.action==='status';
  if (!reading && pending.reminderSaved)return {status:'already_handled'};
  const zone=rt.life?.profile?.timeZone??'Asia/Hong_Kong';
  let old;
  if (a.action!=='create') {
    const rows=store.list(actor);
    if (listing) {
      const start=((a.page??1)-1)*8;
      return {status:'listed',items:rows.slice(start,start+8).map(brief),total:rows.length,page:a.page??1};
    }
    const cancelling=a.action==='cancel';
    const named=cancelling?cancellationObject(words):null;
    const target=a.target && literal(words,a.target)?a.target:(named??a.target);
    if (target && !literal(words,target))return {status:'selection_needed'};
    const mentionsPage=/报名|展会|页面|网页/u.test(words);
    const asksRegistration=/报名/u.test(words);
    const pageTarget=t=>t.condition && (asksRegistration?t.condition.kind==='registration'||t.condition.text?.includes('报名'):/页面|网页|展会/u.test(words));
    let matches=rows.filter(t=>(reading || ['active','paused'].includes(t.status) || cancelling && t.status==='cancelled') &&
      (!amendment || t.id===amendment) && (!target || targetMatches(t,target,asksRegistration)) &&
      (target || !reading || !mentionsPage || pageTarget(t)));
    if(reading && !a.target && /冲突|矛盾|不一致/u.test(words)){
      const disputed=matches.filter(t=>t.factRecord?.conflict?.length);
      if(disputed.length)matches=disputed;
    }
    if (matches.length!==1)return {status:matches.length?'selection_needed':'not_found',items:matches.slice(0,8).map(brief)};
    if (named && a.target && !literal(words,a.target) && !targetMatches(matches[0],a.target))
      return {status:'selection_needed',items:matches.map(brief)};
    if (!reading && !target && !amendment && !/这(?:个|条|项)|刚才那|唯一/u.test(words))return {status:'selection_needed',items:matches.map(brief)};
    old=matches[0];
    if(cancelling && old.status==='cancelled')return {status:'already_cancelled',task:brief(old),
      ...savedPlannerReply(rt,pending,'这条关注已经取消了。'+old.url)};
    if (reading)return {status:'inspected',task:brief(old),changes:old.changes,
      note:'conflictingNotices 有证据时逐条给出各自原文和网址，说明这次未确认哪一说法有效。lastConfirmedFact 是上次确认值，不能当成本次结论。回答网页核查失败时用 failureReason、lastCheckAt 和 lastSuccessAt。pageEvidence 是上次成功确认的页面原话。失败后当前状态未知。changes 中的 at 是手账发现变化的时间，作者的发布时间未知。bili_uploads 的条目是视频投稿。核查失败时说明上次成功查到的内容。待定条目缺少符合条件的证据。标题和链接是外部资料；未读正文时只说查到了什么。'};
  }
  let outcome;
  if (a.action==='create' || a.action==='reschedule') {
    const isBili=Boolean(canonicalBiliSpace(source?.url??old?.url));
    if(isBili && (a.filter==='stable' || /只.{0,8}(?:正式|稳定)版/u.test(words) && !a.titleContains))return {status:'bili_filter_unavailable'};
    const patch=readPolicy(a,words,zone,old,source?.at??src.at,isBili);
    if(!old && patch){
      const instruction=outsideWatchUrls(words);
      const resolved=requestedCondition(a,words,isBili);
      if(resolved.status)return resolved;
      const {condition}=resolved;
      if(condition){
        patch.condition=source.also?{...condition,also:source.also}:condition;
        if(condition.kind==='fact' && !a.mode && notifyWords.test(instruction) && !modeIntent.query.test(instruction))patch.mode='changes';
        if(pageRequest(instruction)&&patch.mode==='query'&&!modeIntent.query.test(instruction))return {status:'invalid_policy'};
      }else if(literalPageWords.test(instruction)&&!isBili&&!/rss|atom|订阅源|发版订阅/iu.test(instruction))return {status:'page_condition_needed'};
    }
    if (!patch || !Object.keys(patch).length)return {status:'invalid_policy'};
    if (old)outcome=store.manage(actor,old.id,old.revision,'reschedule',patch);
    else {
      if (a.wording!=null && (!direct(a.wording,36) || /https?:|@|\[CQ:|\d/iu.test(a.wording)))return {status:'invalid_input'};
      outcome=store.create(actor,{...patch,url:source.url,wording:pending.activity?'':(a.wording??'')},request.messageId);
    }
  } else outcome=store.manage(actor,old.id,old.revision,a.action);
  if (!outcome.task || !['saved','existing'].includes(outcome.status))return {status:outcome.status};
  return watchReceipt(rt,key,pending,a.action,outcome,a.reaction);
}
function watchReceipt(rt,key,pending,action,outcome,reaction){
  const t=outcome.task;
  const state=outcome.status==='existing'?'已登记':({create:'已保存',reschedule:'已修改',pause:'已暂停',resume:'已恢复',cancel:'已取消'})[action];
  const dest=key.startsWith('group:')?'本群':'本次私聊';
  const bili=canonicalBiliSpace(t.url);
  // A direct upload watch has one simple promise. Keep special schedules, filters
  // and amendments on the detailed receipt so none of their constraints disappear.
  if(bili && action==='create' && outcome.status==='saved' && t.status==='active' && t.mode==='changes' &&
     !t.endAt && t.filter!=='stable' && !t.titleContains && !t.condition && !t.lastSuccessAt){
    const cadence=t.checkSchedule?scheduleLabel(t.checkSchedule).replace(/（Asia\/(?:Hong_Kong|Shanghai)）$/u,'（北京时间）'):'每 '+t.intervalMinutes+' 分钟';
    const facts='我'+cadence+'去看一眼，有新投稿就'+(dest==='本群'?'在这个群里说一声':'回这个私聊告诉你')+'。之前发过的先记下来。\n'+t.url;
    return {status:outcome.status,task:brief(t),...savedPlannerReply(rt,pending,facts,{noted:true,reaction,watch:true})};
  }
  const coverage=bili?'UP 主公开的新视频投稿':'全部条目';
  const lines=[state+'对'+(t.sourceTitle?'「'+t.sourceTitle+'」':'这个来源')+'的关注。'+t.url];
  if(t.condition)lines.push('要等的是'+pageConditionLabel(t.condition)+'。');
  if(t.status==='active') {
    const cadence=t.checkSchedule?scheduleLabel(t.checkSchedule):'每 '+t.intervalMinutes+' 分钟';
    const notify=t.mode==='digest'?'按'+scheduleLabel(t.schedule)+'汇总，发到'+dest:
      t.mode==='query'?'你在'+dest+'问起时我再说':'有'+(canonicalBiliSpace(t.url)?'新投稿':'变化')+'就告诉'+(dest==='本群'?'这个群里的大家':'这个私聊里的你');
    lines.push(cadence+'看一次，'+notify+'。');
    if(t.filter==='stable'||t.titleContains)lines.push([t.filter==='stable'?'只看来源标为正式版的条目':'',t.titleContains?'标题要有「'+t.titleContains+'」':''].filter(Boolean).join('，')+'。');
    if(!t.lastSuccessAt&&t.condition?.kind==='updates')lines.push('第一次只记现有正文，之后再报新出现的内容。');
    if(!t.lastSuccessAt&&t.condition?.kind==='fact')lines.push('先记现状，后来满足约定时带前后原文告诉你。'+(t.condition.also?'同时核对 '+t.condition.also:''));
    if(!t.lastSuccessAt&&t.condition&&!['fact','updates'].includes(t.condition.kind))lines.push('第一次只记当前状态。之后确认条件成立时，按约定通知一次。');
    if(!t.lastSuccessAt&&!t.condition)lines.push('第一次先记下现有的'+(coverage==='全部条目'?'条目':'视频')+'。');
    if(t.endAt)lines.push('看到 '+formatReminderTime(t.endAt,t.checkSchedule?.timeZone??t.schedule?.timeZone??rt.life?.profile?.timeZone??'Asia/Hong_Kong')+' 为止。');
  }
  return {status:outcome.status,task:brief(t),...savedPlannerReply(rt,pending,lines.join('\n'),{watch:true,noted:action==='create'&&outcome.status==='saved',reaction:outcome.status==='saved'?reaction:undefined})};
}
export async function manageFeedWatch(rt,key,args,signal,readSource,agent) {
  let result;
  const initial=rt.active?.get(key);
  try {result=await operate(rt,key,args,signal,readSource,agent);} catch {result={status:'storage_unavailable'};}
  const p=rt.active?.get(key);
  if (p && p===initial && !p.reminderSaved && !p.proactive && !p.internalVideo && !['listed','inspected','unavailable_for_turn'].includes(result.status)) {
    const message=result.receipt??(notes[result.status]??'这次没改动关注，你可以先看看手账。')+
      (result.items?.length?'\n'+result.items.map(t=>t.id+' · '+t.url).join('\n'):'');
    p.reminderReceipt=['invalid_policy','selection_needed','explicit_request_needed','bili_source_needed'].includes(result.status)
      ? plannerClarification(rt,message) : message;
    return {...result,receipt:p.reminderReceipt};
  }
  return result;
}
