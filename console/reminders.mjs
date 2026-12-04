import {normalizeReminderSchedule,reminderOccurrence} from '../packages/dsh-social-runtime/reminder-schedule.mjs';
import {ReminderStore} from '../packages/dsh-social-runtime/reminder-store.mjs';
import {watchErrorReason} from '../packages/dsh-social-runtime/page-watch.mjs';
import {FeedWatchStore} from '../packages/dsh-social-runtime/feed-watch-store.mjs';
import {publicFeedEntryLink} from '../packages/dsh-social-runtime/feed-reader.mjs';
import {quiet} from '../packages/dsh-social-runtime/proactive.mjs';
import {allowAccess} from '../packages/dsh-social-runtime/onebot-chat.mjs';
import {conversationPath} from '../packages/dsh-social-runtime/conversation-paths.mjs';
import {lstatSync} from 'node:fs';

const errors = {
  invalid_input: [400, '请检查提醒的编辑内容。'],
  invalid_occurrence:[400,'这次安排与原日程不一致，请重新选一次。'],
  occupied_slot:[409,'同一项安排在这个时点已经有一次，请换个时间。'],
  invalid_schedule: [400, '请检查日期、时间、重复方式和时区。'],
  past_due: [400, '单次提醒的时间已过，请改到未来。'],
  not_found: [404, '当前维护者的清单中没有这项提醒。'],
  stale_revision: [409, '这项提醒刚有更新。请重新读取，再决定是否修改。'],
  invalid_state: [409, '提醒状态已变化。请重新读取查看当前安排。'],
  storage_unavailable: [503, '本机提醒记录暂时无法读写。请稍后重新读取。'],
  disabled: [409, '手账委托已关闭，请先打开开关并保存。'],
  forbidden_scope: [403, '这个会话当前不能作为接收对象，请重新读取手账并选择。'],
  limit: [409, '委托已达到数量上限，请先取消不用的任务。'],
};
const scheduleKeys=['kind','date','weekday','time','timeZone','startDate'];
const requestId=/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu;
const checkedSchedule=value=>objectWithKeys(value,scheduleKeys);
const validWording=value=>typeof value==='string' && value.length<=36 &&
  !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069@]|https?:|\[CQ:/iu.test(value);

function fail(status) {
  const [code, error] = errors[status] ?? errors.storage_unavailable;
  return {code, body:{error}};
}

function objectWithKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.includes(k));
}

function visibleTask(task, quietHours) {
  const {id, scope, text, revision, status, schedule, deliveryMode, catchUpMinutes, nextAt, last, createdAt, origin} = task;
  return {id, scope, text, revision, status, schedule, deliveryMode, catchUpMinutes, nextAt, createdAt, origin,
    edits:task.edits,recent:task.recent,quietAtNext:Number.isFinite(nextAt) && quiet(quietHours,nextAt),
    last:last ? {dueAt:last.dueAt, attemptAt:last.attemptAt, settledAt:last.settledAt,
      outcome:last.outcome, reason:last.reason} : null};
}

function visibleWatch(task) {
  const {id,scope,url,sourceKind,status,revision,mode,filter,titleContains,schedule,checkSchedule,intervalMinutes,createdAt,origin,
    nextCheckAt,nextDigestAt,lastCheckAt,lastSuccessAt,lastResult,lastError,endAt,changes,lastDelivery,pendingReviewCount,reviewTitles}=task;
  return {kind:'watch',id,scope,url,sourceKind,sourceTitle:task.sourceTitle,sourceTopic:task.sourceTopic,condition:task.condition,factConflict:task.factRecord?.conflict??[],pageState:task.pageState,pageEvidence:task.pageEvidence,failureReason:watchErrorReason(task.lastError),status,revision,mode,filter,titleContains,schedule,checkSchedule,intervalMinutes,createdAt,origin,
    nextCheckAt,nextDigestAt,lastCheckAt,lastSuccessAt,lastResult,lastError,endAt,pendingReviewCount,reviewTitles,
    changes:changes.map(item=>{
      const link=publicFeedEntryLink(item.link);
      return {...item,link:link.split('#')[0]===url?'':link};
    }),
    lastDelivery:lastDelivery && {outcome:lastDelivery.outcome,reason:lastDelivery.reason,count:lastDelivery.count,attemptAt:lastDelivery.attemptAt}};
}

// The group member profile is created from that member's inbound messages.
// Delivery independently checks current membership with OneBot before sending.
function permittedScope(root,owner,scope,config) {
  if (!config || typeof scope!=='string')return false;
  const m=/^(private|group):([1-9]\d{4,14})$/u.exec(scope);
  if (!m || !allowAccess(config,{kind:m[1],id:m[2],key:scope},owner))return false;
  if (m[1]==='private')return m[2]===owner;
  if (!config.groupAllowFrom.includes(m[2]))return false;
  try {return lstatSync(conversationPath(root,scope,'members',owner,'profile.json')).isFile();}
  catch {return false;}
}

function plannerDestinations(root,owner,config) {
  if(!config)return [];
  const scopes=['private:'+owner,...config.groupAllowFrom.map(id=>'group:'+id)];
  return scopes.filter(scope=>permittedScope(root,owner,scope,config)).map(scope=>({
    scope,label:scope.startsWith('private:')?'我的 QQ 私聊':'QQ群 '+scope.slice(6)
  }));
}

function checkDestination(root,owner,scope,planner) {
  if(!planner.enabled)return fail('disabled');
  if(!permittedScope(root,owner,scope,planner.access()))return fail('forbidden_scope');
  return null;
}

function createTask(root,identity,input,quietHours,planner) {
  const isWatch=input.kind==='watch';
  const fields=isWatch?['url','condition','mode','intervalMinutes','checkSchedule','schedule','filter','titleContains','endAt']:['text','schedule','deliveryMode','catchUpMinutes'];
  if ((!isWatch && input.kind!=='reminder') || !objectWithKeys(input,['action','kind','requestId','scope','wording',...fields]) ||
      typeof input.requestId!=='string' || !requestId.test(input.requestId) ||
      input.wording!==undefined && !validWording(input.wording) ||
      (input.schedule!=null || !isWatch) && !checkedSchedule(input.schedule) ||
      isWatch && input.checkSchedule!=null && !checkedSchedule(input.checkSchedule))return fail('invalid_input');
  const denied=checkDestination(root,identity.ownerQQ,input.scope,planner);
  if(denied)return denied;
  const actor={owner:identity.ownerQQ,account:identity.botQQ,scope:input.scope};
  const source='planner:'+input.requestId.toLowerCase();
  try {
    let receipt;
    if(isWatch){
      if(typeof input.url!=='string')return fail('invalid_input');
      const uid=/^(?:UID\s*[:：]?\s*)?([1-9]\d{0,18})$/iu.exec(input.url.trim());
      const url=uid?'https://space.bilibili.com/'+uid[1]:input.url.trim();
      const {condition,mode,intervalMinutes=60,checkSchedule,schedule,filter,titleContains,endAt,wording}=input;
      receipt=new FeedWatchStore(root).create(actor,{url,condition,mode,intervalMinutes,checkSchedule,schedule,filter,titleContains,endAt,wording},source);
    }else{
      const {text,schedule,deliveryMode,catchUpMinutes,wording}=input;
      receipt=new ReminderStore(root).create(actor,{text,schedule,deliveryMode,catchUpMinutes,wording},source);
    }
    if(!['saved','existing'].includes(receipt.status))return fail(receipt.status);
    return {code:receipt.status==='saved'?201:200,body:{status:receipt.status,task:isWatch?visibleWatch(receipt.task):visibleTask(receipt.task,quietHours)}};
  }catch{return fail('storage_unavailable');}
}

export function consoleReminders(root, identity, input, quietHours,planner={enabled:false,access:()=>null}) {
  const {botQQ:account, ownerQQ:owner} = identity;
  if (![account,owner].every(id => typeof id === 'string' && /^[1-9]\d{4,14}$/.test(id))) {
    return {code:409,body:{error:'请先在「角色与称呼」设置角色和维护者的 QQ 身份。'}};
  }
  const list = input?.action === 'list';
  if(input?.action==='create')return createTask(root, identity, input, quietHours,planner);
  const reschedule = input?.action === 'reschedule';
  if (input?.kind==='watch') {
    if (!objectWithKeys(input,['kind','action','id','revision',...(reschedule?['patch']:[])]) ||
        !['reschedule','pause','resume','cancel'].includes(input.action) || !/^fw_[a-f0-9]{20}$/.test(input.id) ||
        !Number.isSafeInteger(input.revision) || input.revision<1 ||
        reschedule && (!objectWithKeys(input.patch,['mode','filter','intervalMinutes','schedule','checkSchedule','titleContains','endAt']) ||
          !Object.keys(input.patch).length || input.patch.checkSchedule!=null && !checkedSchedule(input.patch.checkSchedule) ||
          input.patch.schedule!=null && !checkedSchedule(input.patch.schedule))) return fail('invalid_input');
    try {
      const store=new FeedWatchStore(root);
      const row=store.listAdmin(account,owner).find(t=>t.id===input.id);
      if (!row) return fail('not_found');
      if ((reschedule || input.action==='resume') && row.origin==='planner'){
        const denied=checkDestination(root,owner,row.scope,planner);
        if(denied)return denied;
      }
      const result=store.manage({account,owner,scope:row.scope},row.id,input.revision,input.action,input.patch);
      return result.status==='saved' ? {code:200,body:{task:visibleWatch(result.task)}} : fail(result.status);
    } catch {return fail('storage_unavailable');}
  }
  if(['move_once','set_done'].includes(input?.action)){
    const move=input.action==='move_once';
    if(!objectWithKeys(input,['action','id','revision','originalAt','expectedAt',move?'when':'done']))return fail('invalid_input');
    try{
      const store=new ReminderStore(root),task=store.listAdmin(account,owner).find(t=>t.id===input.id);
      if(!task)return fail('not_found');
      const actor={account,owner,scope:task.scope},patch={originalAt:input.originalAt,expectedAt:input.expectedAt};
      if(move){
        if(task.origin==='planner'){
          const denied=checkDestination(root,owner,task.scope,planner);
          if(denied)return denied;
        }
        const when=normalizeReminderSchedule(input.when);
        if(when?.kind!=='once' || when.timeZone!==task.schedule.timeZone)return fail('invalid_schedule');
        patch.at=reminderOccurrence(when,0);
      }else patch.done=input.done;
      const result=store.changeOccurrence(actor,task.id,input.revision,patch);
      return result.status==='saved'?{code:200,body:{task:visibleTask(result.task,quietHours)}}:fail(result.status);
    }catch{return fail('storage_unavailable');}
  }
  const keys = list ? ['action'] : reschedule ? ['action','id','revision','schedule','catchUpMinutes'] : input?.action==='set_mode'?['action','id','revision','deliveryMode']:['action','id','revision'];
  if (!objectWithKeys(input, keys)) return fail('invalid_input');
  if (!list && (!['set_mode','pause','resume','cancel','reschedule'].includes(input.action) ||
    typeof input.id !== 'string' || !/^rm_[a-f0-9]{20}$/.test(input.id) ||
    !Number.isSafeInteger(input.revision) || input.revision < 1)) return fail('invalid_input');
  if (reschedule && (!checkedSchedule(input.schedule) ||
    !Number.isInteger(input.catchUpMinutes) || input.catchUpMinutes < 0 || input.catchUpMinutes > 1440)) return fail('invalid_input');
  try {
    const store = new ReminderStore(root);
    const tasks = store.listAdmin(account,owner);
    if (list) return {code:200,body:{enabled:planner.enabled, destinations:plannerDestinations(root,owner,planner.access()),tasks:tasks.map(task => visibleTask(task,quietHours)),
      watches:new FeedWatchStore(root).listAdmin(account,owner).map(visibleWatch)}};
    const task = tasks.find(t => t.id === input.id);
    if (!task) return fail('not_found');
    if ((reschedule || input.action==='set_mode' || input.action==='resume') && task.origin==='planner'){
      const denied=checkDestination(root,owner,task.scope,planner);
      if(denied)return denied;
    }
    const actor = {account,owner,scope:task.scope};
    const patch = reschedule ? {schedule:input.schedule,catchUpMinutes:input.catchUpMinutes} : input.action==='set_mode'?{deliveryMode:input.deliveryMode}:{};
    const receipt = store.manage(actor,task.id,input.revision,input.action,patch);
    return receipt.status === 'saved' ? {code:200,body:{task:visibleTask(receipt.task,quietHours)}} : fail(receipt.status);
  } catch { return fail('storage_unavailable'); }
}
