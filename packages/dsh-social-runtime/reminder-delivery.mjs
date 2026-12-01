import { quiet } from './proactive.mjs';
import {createHash} from 'node:crypto';
import { allowAccess, validChatRef } from './onebot-chat.mjs';
import { loadControls } from './controls.mjs';
import { plannerOpening } from './planner-voice.mjs';

const messageId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^-?[1-9]\d{0,23}$/.test(String(value));

function watchNotice(rt,claim) {
  const {task,changes,count}=claim;
  const total = count ?? changes.length;
  let linkSpace=600;
  const lines = changes.slice(0,5).map(item => {
    if(item.proof){
      const {before,after}=item.proof;
      return [task.condition.text,'之前：「'+before.quote+'」',...(before.url!==after.url?[before.url]:[]),'现在：「'+after.quote+'」',after.url].join('\n');
    }
    const label=task.sourceKind==='page'?item.title:(item.kind==='revised'?'修订 · ':'新增 · ')+item.title;
    if (!item.link || item.link===task.url || item.link.length>linkSpace) return label;
    linkSpace-=item.link.length;
    return label+'\n'+item.link;
  });
  if (total > lines.length) lines.push('本批共 '+total+' 项，原会话可查询最近的变化。');
  return [task.wording||plannerOpening(rt,'update',claim),...lines,...(task.condition?.kind==='fact'?[]:['来源 '+task.url])].filter(Boolean).join('\n');
}

export function canUseConnection(rt) {
  const conn = rt.bridge.opts.conn;
  return !rt.closed && !rt.bridge.stopped && conn?.connected === true &&
    conn.snapshot?.().identity === 'verified' && String(conn.selfId) === String(rt.cfg.botQQ);
}

export function delegatedTasksEnabled(rt) {
  const config = rt.bridge.opts.config;
  const controls = loadControls(rt.cfg.adminRoot) ?? rt.cfg.controls ?? {};
  return controls.remindersEnabled !== false && config.enabled === true && !config.dryRun;
}

export function taskPolicy(rt, task, ref) {
  const config = rt.bridge.opts.config;
  if (!delegatedTasksEnabled(rt)) return 'disabled';
  if (String(rt.cfg.botQQ) !== task.account || !validChatRef(ref) || !allowAccess(config,ref,task.owner)) return 'permission';
  if (task.origin==='planner' && (String(rt.cfg.ownerQQ)!==task.owner ||
      ref.kind==='group' && !config.groupAllowFrom?.includes(ref.id))) return 'permission';
  return null;
}

export function taskChat(task) {
  const [kind,id] = task.scope.split(':');
  return {kind,id,key:task.scope};
}

export async function originalMember(rt, task, ref) {
  if (ref.kind !== 'group') return true;
  try {
    const member = await rt.bridge.opts.conn.call('get_group_member_info',{group_id:ref.id,user_id:task.owner,no_cache:true},4000);
    return String(member?.group_id) === ref.id && String(member?.user_id) === task.owner;
  } catch { return false; }
}

function reasonForSkipping(rt, claim, ref, now) {
  const policy = taskPolicy(rt,claim.task,ref);
  if (policy) return policy;
  const config = rt.bridge.opts.config, controls = loadControls(rt.cfg.adminRoot) ?? rt.cfg.controls ?? {};
  const hours = controls.quietHours ?? config.proactiveQuietHours ?? '00:00-08:00';
  if (quiet(hours,claim.dueAt) || quiet(hours,now) || (rt.bridge.mutedUntil?.get(ref.key) ?? 0) > now) return 'quiet';
  return null;
}

function mentionSelected(rt,claim) {
  const controls=loadControls(rt.cfg.adminRoot)??rt.cfg.controls??{};
  const chance=controls.plannerMentionChance??0.1;
  const roll=createHash('sha256').update(JSON.stringify([claim.account,claim.id,claim.dueAt])).digest().readUInt32BE(0)/2**32;
  return controls.proactiveEnabled===true && controls.timedProactiveEnabled!==false && roll<chance;
}

// Read the original row again while drafting and at the platform send boundary.
// The social scheduler only carries identifiers, never another chat's task text.
export function livePlannerMention(rt,key,ref,now=Date.now()) {
  try{
    if(!ref || key!==ref.scope || now<ref.dueAt || now-ref.dueAt>=5*60000 || !mentionSelected(rt,ref))return null;
    const task=rt.reminders.list(ref).find(t=>t.id===ref.id);
    if(task?.deliveryMode!=='casual' || task.revision!==ref.revision || task.last?.dueAt!==ref.dueAt ||
       task.last.outcome!=='offered' || reasonForSkipping(rt,{task,dueAt:ref.dueAt},taskChat(task),now))return null;
    return task;
  }catch{return null;}
}

async function offerMention(rt,claim,ref,now) {
  const {task}=claim, store=rt.reminders, ex=rt.expansion;
  const skip=reason=>store.settle(claim,'skipped',undefined,reason);
  if(now()-claim.dueAt>=60_000 || !mentionSelected(rt,claim))return skip('mention_skipped');
  if(!ex || ex.proactiveGate(ref.key,{origin:'planner'}))return skip('no_opportunity');
  let slot,chat;
  try{
    if(ref.kind==='private' && !await ex.cross.isFriend(ref.id))return skip('permission');
    chat=await rt.bridge.ensureChat(ref);
    if(!mentionSelected(rt,claim) || reasonForSkipping(rt,claim,ref,now()))return skip('mention_skipped');
    slot=ex.claimProactive(ref.key,'planner',{early:true,maxAdvanceMs:30*60000});
    if(!slot)return skip('no_opportunity');
    if(store.settle(claim,'offered')){
      slot.plannerMention={account:claim.account,scope:task.scope,owner:task.owner,id:task.id,revision:task.revision,dueAt:claim.dueAt};
      if(livePlannerMention(rt,ref.key,slot.plannerMention,now())){
        chat.socialScheduledSlot=slot;
        rt.bridge.pendingProactive.add(ref.key);
        if(rt.dispatch(chat,'[手账话题候选] 只根据本次手账依据自然开口，也可以直接跳过。')!==false)return;
      }
    }
  }catch{skip('no_opportunity');}
  if(slot){
    if(chat?.socialScheduledSlot===slot){chat.socialScheduledSlot=null;rt.bridge.pendingProactive.delete(ref.key);}
    ex.schedule.complete(slot,'planner-unavailable');
  }
}

// A delegated reminder does not borrow a live reply turn or its expression
// counters. A plain OneBot text segment cannot turn user text into an @ or CQ action.
export class ReminderDelivery {
  constructor(rt, {now = Date.now} = {}) {
    this.rt = rt;
    this.now = now;
    this.nextAttemptAt = 0;
  }

  start() {
    const poll = async () => {
      let wait = 15_000;
      try {
        await this.tick();
        if (canUseConnection(this.rt) && this.rt.cfg.controls?.remindersEnabled !== false &&
            this.rt.bridge.opts.config.enabled && !this.rt.bridge.opts.config.dryRun) {
          const next = this.rt.reminders.nextWakeAt(String(this.rt.cfg.botQQ));
          if (next != null) wait = Math.max(100,Math.min(wait,Math.max(this.nextAttemptAt,next)-this.now()));
        }
      } catch { this.rt.status({reminderError:'提醒记录暂时无法读写'}); }
      if (!this.rt.closed) { this.timer = setTimeout(poll,wait); this.timer.unref?.(); }
    };
    this.timer = setTimeout(poll,1000);
    this.timer.unref?.();
  }

  stop() {
    clearTimeout(this.timer);
    return this.work;
  }

  tick() {
    if (!this.work) this.work = this.drain().finally(() => { this.work = null; });
    return this.work;
  }

  async drain() {
    const rt = this.rt, reminders = rt.reminders, watches = rt.feedWatches, account = String(rt.cfg.botQQ ?? '');
    if (rt.closed || rt.bridge.stopped || !/^[1-9]\d{4,14}$/.test(account)) return;
    const now = this.now();
    const reminderDue = (reminders.nextWakeAt(account) ?? Infinity) <= now;
    const watchDue = watches && (watches.nextWakeAt(account) ?? Infinity) <= now;
    if (!reminderDue && !watchDue) return;
    if (!delegatedTasksEnabled(rt)) {
      if (reminderDue) reminders.discardDue(account,'disabled');
      if (watchDue) watches.suspend(account);
      return;
    }
    if (!canUseConnection(rt) || this.now() < this.nextAttemptAt) return;
    // Bounded per pass. Successful attempts respect the bridge send interval.
    // Skipping a disabled target does not hold up another target.
    for (let i = 0; i < 16 && canUseConnection(rt) && this.now() >= this.nextAttemptAt; i++) {
      let store = reminders, claim = reminderDue && reminders.claimDue(account);
      if (!claim && watchDue) {
        store = watches;
        claim = watches.claimDelivery(account);
      }
      if (!claim) return;
      const {task} = claim;
      const ref = taskChat(task), {kind,id} = ref;
      let reason = reasonForSkipping(rt,claim,ref,this.now());
      if (!reason && kind === 'group') {
        // The requester may have left this group since creating the reminder.
        const member = await originalMember(rt,task,ref);
        if (!canUseConnection(rt)) { store.releaseClaim(claim); return; }
        if (!member) reason = 'permission';
        reason ??= reasonForSkipping(rt,claim,ref,this.now());
      }
      if (reason) { store.settle(claim,'skipped',undefined,reason); continue; }
      if(store===reminders && task.deliveryMode==='silent'){store.settle(claim,'skipped',undefined,'record_only');continue;}
      if(store===reminders && task.deliveryMode==='casual'){await offerMention(rt,claim,ref,this.now);continue;}
      const text = store === watches ? watchNotice(rt,claim) : [task.wording || plannerOpening(rt,'due',claim) || '到时间了。',task.text].join('\n');
      const segments = [{type:'text', data:{text}}];
      if (!canUseConnection(rt)) { store.releaseClaim(claim); return; }
      if (!store.beginSend(claim)) continue;
      this.nextAttemptAt = this.now() + Math.max(0, Number(rt.bridge.opts.config.sendIntervalMs) || 0);
      let outcome = 'unknown', receipt;
      try {
        const result = await rt.bridge.opts.conn.call('send_msg',{
          message_type:kind, ...(kind === 'group' ? {group_id:id} : {user_id:id}), message:segments,
        });
        if (messageId(result?.message_id)) { receipt = String(result.message_id); outcome = 'confirmed'; }
      } catch (error) {
        if (['ONEBOT_ACTION_REJECTED','ONEBOT_NOT_CONNECTED','ONEBOT_IDENTITY_UNVERIFIED','ONEBOT_TOO_MANY_PENDING'].includes(error?.code)) outcome = 'failed';
      }
      // Never retry a possibly transmitted message, including on journal failure.
      if (store.settle(claim,outcome,receipt) && outcome === 'confirmed') {
        rt.store.sent(task.scope,segments,{message_id:receipt});
      }
    }
  }
}
