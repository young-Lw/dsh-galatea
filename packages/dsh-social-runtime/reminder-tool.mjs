import { inboundSegments, isForwarded } from './inbound-content.mjs';
import { quiet } from './proactive.mjs';
import { formatReminderTime } from './reminder-store.mjs';
import { plannerClarification,plannerReplyText,savedPlannerReply } from './planner-voice.mjs';

const actions = ['create','list','set_mode','reschedule','pause','resume','cancel'];
const kinds = ['once','daily','weekdays','weekly'];
const string = (maxLength, description) => ({type:'string',maxLength,description});
export const reminderSchema = {
  type:'object', additionalProperties:false, required:['action','evidence'],
  description:'本人委托的手账日程。新增用 create，改变是否到点提醒用 set_mode，后者只改原项，无需再问时间。普通记日程默认偶尔聊起。日常提及、他人引文或假设不建单。',
  properties:{
    action:{type:'string',enum:actions}, evidence:string(40,'本批中本人直接提出该要求的消息 id'),
    text:string(160,'create 时从委托原文摘取提醒事项，去掉时间和称呼'),
    wording:string(36,'可选。按角色说一句简短开场；到点时程序另附事项原文。'),
    timeWords:string(100,'创建或改期必填。逐字摘取本人提出时间的原话。'),
    schedule:{type:'object', additionalProperties:false, required:['kind','time'],properties:{
      kind:{type:'string',enum:kinds}, time:string(5,'当地24小时制 HH:mm'),
      date:string(10,'单次当地日期 YYYY-MM-DD；相对日期参照本轮程序时间。'),
      weekday:{type:'integer',minimum:1,maximum:7,description:'每周几，周一为1，周日为7。'},
      timeZone:string(64,'仅当本人明确指定时区才填写 IANA 名称，否则使用原时区。')
    }},
    zoneWords:string(60,'跨时区时从原话摘取时区要求。'),
    catchUpMinutes:{type:'integer',minimum:0,maximum:1440,description:'错过默认跳过。仅按本人明确的宽限分钟数补最近一次。'},
    catchUpWords:string(80,'设置补发窗口时，逐字摘取本人提出补发的依据。'),
    id:string(28,'明确指名的提醒编号'), query:string(100,'按事项找回，从本条原话摘取。多项匹配先列表。'),
    page:{type:'integer',minimum:1,maximum:100,description:'查看时每页 10 项'}
  }
};
const fields = {create:['text','wording','schedule','timeWords','zoneWords','catchUpMinutes','catchUpWords'],
  reschedule:['id','query','schedule','timeWords','zoneWords','catchUpMinutes','catchUpWords'],
  list:['query','page'],set_mode:['id','query'],pause:['id','query'],resume:['id','query'],cancel:['id','query']};
const plain = (value,max) => typeof value==='string' && !!value.trim() && value===value.trim() &&
  value.length<=max && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value);
const includes = (source, literal) => plain(literal,160) && source.includes(literal);
const opWords = {
  create: /提醒|(?:记到|记进|记在|加到|写进)(?:我的)?手账|帮我(?:记下|记一下|安排)|(?:叫醒|叫|喊|敲|通知|告诉)我|给我发|定.*(?:闹钟|闹铃)|到[时候点].{0,6}(?:叫|喊|敲)|remind|set an alarm/iu,
  list: /日程|安排|手账|提醒|闹钟|闹铃|委托|定时任务|reminder|alarm/iu,
  set_mode: /改|换|还是|以后|一定|务必|偶尔|有空|只记/u,
  pause: /暂停|先停|停一停|停一下|缓一缓|pause/iu,
  resume: /恢复|重新(?:启用|打开|开启)|继续(?:提醒|执行)|resume/iu,
  cancel: /取消|删(?:除|掉)?|撤(?:掉|销)|去掉|别再(?:叫|提醒)|不用再提醒|停止提醒|cancel|delete|remove/iu,
  reschedule: /改(?:到|成|为|时间|期|一下|一改)?|挪|推迟|延[后迟]|提前|换(?:个时间|到|成)|调到|reschedule|change|move/iu
};
// The ordinary model interprets natural requests. Literal evidence confines a
// write to the current speaker's own message; it cannot borrow an attachment,
// a quoted task, an outgoing message or another group member's instruction.
const directWords=words=>words.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu,'');
function requestedMode(words) {
  const clauses=directWords(words).split(/[，,。；;！!]/u);
  const found=new Set();
  for(const clause of clauses){
    if(/(?:只记着|只记录|只记下|别提了|别主动提)/u.test(clause))found.add('silent');
    if(/(?:别|不|无需|取消).{0,5}(?:提醒|聊起|提起|通知)/u.test(clause))continue;
    if(/(?:偶尔|有空|有机会|有时|随缘).{0,6}(?:聊|提|说)/u.test(clause))found.add('casual');
    if(/(?:一定|务必|记得|准时|到点|按时).{0,6}(?:提醒|叫我|喊我|通知)/u.test(clause))found.add('required');
  }
  return found.size===1?[...found][0]:null;
}
function explicitRequest(words, action, content) {
  const outsideQuotes = directWords(words);
  if (!opWords[action].test(outsideQuotes)) return false;
  if (action==='list') return true;
  if(action==='set_mode' && /(?:别|不要|不用|不想|先别).{0,30}(?:改|换|设)(?:成|为|到)/u.test(outsideQuotes))return false;
  const instruction=action==='create' && plain(content,160) ? outsideQuotes.replace(content,'事项') : outsideQuotes;
  if (action==='create' && /(?:取消|删除|暂停|停止|恢复|改到|改成|查看|列出|查询).{0,40}(?:提醒|闹钟)|(?:提醒|闹钟).{0,8}(?:取消|删除|暂停|停止|恢复|改到|改成)/u.test(instruction)) return false;
  if (action!=='create' && /提醒我(?:去|记得|到时)?(?:取消|删除|暂停|恢复|修改)/u.test(instruction)) return false;
  if(/假设|假如|举例|例子|他说|她说|有人说|如果.{0,12}(?:我说|有人说)/u.test(instruction))return false;
  const affirm=action==='set_mode' && requestedMode(instruction)==='casual' ? instruction.replace(/(?:不用|不必|不要|别)(?:再|到点|准时|一定)?提醒我?[了啦]?[,，。；;]/gu,'') : instruction;
  if (/(?:不要|不想|不用|不必|请勿|先别|别)\s*(?:给我|再|帮我)?\s*(?:新增|建|设|定|记|提醒|通知|叫醒|改|删|取消|暂停|恢复|推迟)|(?:do not|don't) (?:set|create|cancel|remind|pause|delete|change)/iu.test(affirm)) {
    return action==='cancel' && /^(?:请)?(?:不用再提醒|别再(?:叫|提醒))/u.test(outsideQuotes);
  }
  return true;
}
export function durationMinutes(words) {
  const parts=[...words.matchAll(/(\d+(?:\.\d+)?|半|[零一二两三四五六七八九十百千]+)\s*(?:个)?\s*(小时|分钟|分(?:钟)?内|hours?|minutes?)/giu)];
  if (!parts.length) return null;
  let total=0;
  for (const [,amount,unit] of parts) {
    let number=Number(amount);
    if (!Number.isFinite(number)) {
      if (amount==='半') number=.5;
      else {
        let digit=0;
        number=0;
        for(const ch of amount.replaceAll('两','二')) {
          const scale={十:10,百:100,千:1000}[ch];
          if(scale){number+=(digit||1)*scale;digit=0;}
          else digit='零一二三四五六七八九'.indexOf(ch);
        }
        number+=digit;
      }
    }
    total+=number*(/小时|hour/iu.test(unit)?60:1);
  }
  return Number.isInteger(total)?total:null;
}
export function scheduleFor(args, words, zone, old, sourceAt) {
  const s=args.schedule;
  if (!s || !includes(words,args.timeWords) || Object.keys(s).some(k=>!['kind','time','weekday','date','timeZone'].includes(k)) ||
      !kinds.includes(s.kind) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time) ||
      (s.kind==='weekly' ? !Number.isInteger(s.weekday)||s.weekday<1||s.weekday>7 : s.weekday!==undefined) ||
      (s.kind==='once' ? !/^\d{4}-\d\d-\d\d$/.test(s.date) : s.date!==undefined)) return null;
  if (s.timeZone!==undefined && (!plain(s.timeZone,64) || s.timeZone!==zone && !includes(words,args.zoneWords))) return null;
  if (args.catchUpMinutes!==undefined && (!Number.isInteger(args.catchUpMinutes) || args.catchUpMinutes<0 ||
      args.catchUpMinutes>1440 || args.catchUpMinutes>0 && (!includes(words,args.catchUpWords) ||
      !/错过|离线|上线|补|迟|晚|宽限|重连|miss|late|catch.up/iu.test(args.catchUpWords) ||
      durationMinutes(args.catchUpWords)!==args.catchUpMinutes))) return null;
  // A one-off request must never become an indefinite recurring grant. Changing
  // only the hour may preserve the recurrence already saved by the user.
  const recurrence = {daily:/每天|每日|天天|每[晚夜早晨]|every (?:day|evening|morning)|daily/iu,
    weekdays:/工作日|周一[到至~～-](?:周|星期)?五|星期一[到至~～-](?:周|星期)?五|weekdays/iu,
    weekly:/每(?:个)?(?:周|星期|礼拜)|周周|weekly|every (?:mon|tue|wed|thu|fri|sat|sun)/iu};
  if (!/(?:\d{1,2}[:：]\d{2}|[零一二三四五六七八九十两\d]+\s*(?:点|时|分|秒)|正午|中午十二|午夜|半小时|一刻钟|noon|midnight|o'clock|[0-9]\s*(?:am|pm)|hour|minute)/iu.test(args.timeWords)) return null;
  if (s.kind!==old?.kind && recurrence[s.kind] && !recurrence[s.kind].test(args.timeWords)) return null;
  // Where the user already wrote a machine-readable wall time/date, compare it
  // directly. Plain-language relative dates still use the current model turn.
  const clock=/([01]?\d|2[0-3])[:：]([0-5]\d)/u.exec(args.timeWords) ??
    /([01]?\d|2[0-3])点(?:(半)|([0-5]?\d)分?)?(?![一二三四五六七八九十刻])/u.exec(args.timeWords);
  if (clock) {
    let hour=Number(clock[1]);
    if (hour<12 && /下午|晚上|傍晚|\bpm\b/iu.test(args.timeWords)) hour+=12;
    if(hour===12 && /凌晨|午夜/u.test(args.timeWords))hour=0;
    const minute=clock[2]==='半'?'30':(clock[2]??clock[3]??'0').padStart(2,'0');
    if (s.time!==String(hour).padStart(2,'0')+':'+minute) return null;
  }
  const date=/\d{4}-\d{2}-\d{2}/u.exec(args.timeWords)?.[0];
  if (s.kind==='once' && date && s.date!==date) return null;
  if (!clock && s.kind==='once' && /(?:^(?:等|再?过)|(?:分钟|小时|分|钟头)(?:之|以)?后|^in\s)/iu.test(args.timeWords)) {
    const delay=durationMinutes(args.timeWords);
    if (delay!==null) {
      let expected;
      try {expected=formatReminderTime(sourceAt+delay*60000,s.timeZone??zone);} catch {return null;}
      if (expected.slice(0,16)!==s.date+' '+s.time) return null;
    }
  }
  const day=/(?:每周|每星期|每礼拜)([一二三四五六日天])/u.exec(args.timeWords)?.[1];
  if (s.kind==='weekly' && day && s.weekday!==('一二三四五六日'.indexOf(day==='天'?'日':day)+1)) return null;
  return {...s,timeZone:s.timeZone??zone};
}
const ruleName = s => s.kind==='weekly'?'每周'+'一二三四五六日'[s.weekday-1]:
  ({once:'单次',daily:'每天',weekdays:'工作日（周一至周五）'})[s.kind];
function brief(task) {
  const next=task.nextAt==null ? null : formatReminderTime(task.nextAt,task.schedule.timeZone);
  const dest=task.scope.startsWith('group:')?'本群（'+task.scope.slice(6)+'）':'本次私聊（'+task.scope.slice(8)+'）';
  return {id:task.id,text:task.text,state:task.status,deliveryMode:task.deliveryMode,rule:ruleName(task.schedule),next,receiveIn:dest,
    catchUpMinutes:task.catchUpMinutes,lastDelivery:task.last?.outcome??null};
}

export function reminderReply(pending, clean) {
  return plannerReplyText(pending,clean);
}

export function manageReminder(rt,key,args,signal,readSource) {
  const result=applyReminder(rt,key,args,signal,readSource);
  const pending=rt.active?.get(key);
  if (!pending || pending.proactive || pending.internalVideo || args?.action==='list' || pending.reminderSaved) return result;
  const messages={
    clarify_schedule:'你希望哪天、几点提醒？手账里这项还没改。',
    selection_needed:'请告诉我要改哪一条提醒，带上事项原文或提醒编号就行。',
    not_found:'在你当前会话的清单里没找到这条提醒。',
    content_source_needed:'请告诉我到点要提醒你的具体事项。',
    explicit_request_needed:'这次没动你的提醒。你想让我到点叫你，还是到点去查有没有更新？',
    storage_unavailable:'当前读写提醒记录失败，请先查看清单核对状态。',
    disabled:'到点提醒已在控制台暂停。',
    source_unavailable:'这条委托的来源无法核实，未更改提醒。',
    past_due:'预定时间已经过去了，请选一个将来的时点。',
    limit:'当前提醒清单已满，可以先取消用不到的旧任务。',
    invalid_state:'这条提醒的当前状态无法执行该操作。',
    stale_revision:'提醒刚刚被改过，请先看一下最新清单。',
    invalid_wording:'这次没记上。提醒开头可以换成一句普通短句。',
    invalid_schedule:'时间规则没有通过校验，请重新告诉我日期和时间。',
    watch_request:'这次要查的是来源有没有更新。刚才没建成这项关注。',
    invalid_input:'请重新告诉我提醒事项和要执行的操作。'
  };
  if(messages[result.status]){
    const choices=result.status==='selection_needed' && result.items?.length
      ? '\n'+result.items.slice(0,5).map(i=>i.text+'（'+i.id+'）').join('\n') : '';
    const message=messages[result.status]+choices;
    pending.reminderReceipt=['clarify_schedule','selection_needed','content_source_needed','explicit_request_needed'].includes(result.status)
      ? plannerClarification(rt,message) : message;
    return {...result,receipt:pending.reminderReceipt};
  }
  return result;
}

export function delegationSource(rt,key,evidence,signal,readSource) {
  const pending=rt.active?.get(key), actor=rt.collections?.actor(key,pending);
  if (!actor || pending.activity && !pending.activity.current?.() || signal?.aborted) return {status:'unavailable_for_turn'};
  const request=(pending.sources??[pending.source]).find(s=>s?.id===evidence && s.qq===actor.owner && s.direction==='in');
  const result=readDelegationSource(rt,key,actor,request,readSource);
  return result.status ? result : {...result,pending,actor,request};
}

export function readDelegationSource(rt,key,actor,request,readSource) {
  if (!request || request.direction!=='in' || request.qq!==actor.owner || isForwarded(request) || !request.journalRef) return {status:'source_unavailable'};
  const src=readSource(rt.store,key,{...request,ref:request.journalRef});
  const raw=src?.raw;
  if (!raw || raw.message_id==null || String(raw.message_id)!==request.messageId ||
      raw.self_id!=null && String(raw.self_id)!==actor.account || raw.sender?.user_id!=null && String(raw.sender.user_id)!==actor.owner ||
      raw.message_type!==key.split(':')[0] || raw.message_type==='private' && (raw.group_id!=null || raw.target_id!=null && String(raw.target_id)!==actor.account))
    return {status:'source_unavailable'};
  const segments=inboundSegments(raw.message);
  const words=segments.filter(s=>s.type==='text').map(s=>s.data?.text??'').join(' ').trim();
  try {
    if (rt.collections.store.sourceRecalled(actor,{scope:key,messageId:request.messageId,sourceAt:request.at}) ||
        rt.store.corrections.history(key,request)) return {status:'source_unavailable'};
  } catch { return {status:'storage_unavailable'}; }
  return {src,words};
}

function applyReminder(rt,key,args,signal,readSource) {
  if (!args || !actions.includes(args.action) || !plain(args.evidence,40) ||
      Object.keys(args).some(k=>!['action','evidence',...fields[args.action]].includes(k)) ||
      (args.query!==undefined&&!plain(args.query,100)) || (args.id!==undefined&&!/^rm_[a-f0-9]{20}$/.test(args.id)) ||
      (args.page!==undefined && (!Number.isInteger(args.page)||args.page<1||args.page>100))) return {status:'invalid_input'};
  if (!rt.reminders) return {status:'unavailable_for_turn'};
  const source=delegationSource(rt,key,args.evidence,signal,readSource);
  if (source.status) return source;
  const {pending,actor,request,src,words}=source;
  if(args.action==='create' && /(?:每次|有新|有了?|一有|一旦)[^，。；\n]{0,16}(?:更新|新视频|新稿|投稿)[^，。；\n]{0,14}(?:提醒我|通知我|告诉我)/u.test(words)){
    return {status:'watch_request',note:'若用户要查来源的更新，应按本人当前要求改用 social_recall.feedWatch；没有保存普通提醒。'};
  }
  if (!words || words.length>3000 || !explicitRequest(words,args.action,args.text)) return {status:'explicit_request_needed',note:'请本人在当前会话直接说明提醒事项或管理动作。'};
  if (args.query && !includes(args.action==='set_mode'?directWords(words):words,args.query)) return {status:'selection_needed'};
  if (rt.cfg.controls?.remindersEnabled===false && ['create','resume'].includes(args.action)) return {status:'disabled',note:'到点提醒已在控制台暂停。'};
  try {
    let outcome, old;
    const action=args.action;
    if (action!=='create') {
      const rows=rt.reminders.list(actor);
      const matches=rows.filter(row=>(!args.query || row.text.includes(args.query)) &&
        (action==='list' || !['cancelled','completed'].includes(row.status)));
      if (action==='list') {
        const offset=((args.page??1)-1)*10;
        return {status:'listed',total:matches.length,page:args.page??1,items:matches.slice(offset,offset+10).map(brief)};
      }
      const named=matches.filter(t=>words.includes(t.text));
      let eligible=matches;
      if (args.id) eligible=matches.filter(t=>t.id===args.id && (words.includes(t.id) || words.includes(t.text)));
      else if (!args.query && named.length) eligible=named;
      else if (!args.query && !(action==='set_mode' && matches.length===1 && /还是|改成|换成/u.test(words)) && !/这(?:个|条|项)|刚才那(?:个|条|项)|唯一|the only/iu.test(words))
        return {status:'selection_needed',items:matches.slice(0,10).map(brief)};
      if (eligible.length!==1) return {status:eligible.length?'selection_needed':'not_found',items:eligible.slice(0,10).map(brief)};
      old=eligible[0];
    }
    if (pending.reminderSaved) return {status:'already_handled',receipt:pending.reminderReceipt};
    if (action==='create'||action==='reschedule') {
      const zone=old?.schedule.timeZone ?? rt.life?.profile?.timeZone ?? 'Asia/Hong_Kong';
      const schedule=scheduleFor(args,words,zone,old?.schedule,src.at);
      if (!schedule) return {status:'clarify_schedule',note:'请向本人核对频率、当地日期、时间或补发窗口。'};
      const spec={schedule,...(args.catchUpMinutes===undefined?{}:{catchUpMinutes:args.catchUpMinutes})};
      if (action==='create') {
        if (!includes(words,args.text) || !plain(args.text,160)) return {status:'content_source_needed'};
        if (args.wording!==undefined && (!plain(args.wording,36)||/https?:|@|\[CQ:|\d/iu.test(args.wording))) return {status:'invalid_wording'};
        const deliveryMode=requestedMode(words)??(/(?:记到|记进|记在|加到|写进)(?:我的)?手账|帮我(?:记下|记一下|安排)/u.test(directWords(words)) && !/提醒我|通知我|叫我|喊我/u.test(directWords(words))?'casual':'required');
        outcome=rt.reminders.create(actor,{...spec,deliveryMode,text:args.text,wording:pending.activity?'':args.wording??''},request.messageId);
      } else outcome=rt.reminders.manage(actor,old.id,old.revision,action,spec);
    } else if(action==='set_mode'){
      const deliveryMode=requestedMode(words);
      if(!deliveryMode)return {status:'explicit_request_needed'};
      outcome=rt.reminders.manage(actor,old.id,old.revision,action,{deliveryMode});
    } else outcome=rt.reminders.manage(actor,old.id,old.revision,action);
    if (!outcome?.task || !['saved','existing'].includes(outcome.status)) return {status:outcome?.status??'storage_unavailable'};
    const item=brief(outcome.task), verb=outcome.status==='existing'?'已登记':
      ({create:'已保存',pause:'已暂停',resume:'已恢复',cancel:'已取消',reschedule:'已改期',set_mode:'已更新提醒方式'})[action];
    const muted=item.next && quiet(rt.cfg.controls?.quietHours??rt.bridge.opts.config.proactiveQuietHours??'00:00-08:00',outcome.task.nextAt);
    const where=key.startsWith('group:')?'本群':'这个私聊';
    const next=!item.next?'当前没有下次发送时间。':item.deliveryMode==='required'?item.rule+'提醒，下次是 '+item.next+'，发到'+where+'。':
      item.rule+'，下次是 '+item.next+'。'+(item.deliveryMode==='silent'?'只记在手账里。':'有合适的机会才在'+where+'聊起。');
    const facts='「'+item.text+'」'+verb+'。'+next+
      (muted?'这个时点处于静默时段（UTC+8），届时会跳过。':'');
    return {status:outcome.status,item,...savedPlannerReply(rt,pending,facts,{noted:action==='create'&&outcome.status==='saved'})};
  } catch { return {status:'storage_unavailable',note:'未能核对提醒存储，需要查看清单后再判断。'}; }
}
