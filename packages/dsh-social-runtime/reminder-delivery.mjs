import { quiet } from './proactive.mjs';
import { allowAccess, validChatRef } from './onebot-chat.mjs';
import { loadControls } from './controls.mjs';
import { plannerOpening } from './planner-voice.mjs';

const messageId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^-?[1-9]\d{0,23}$/.test(String(value));

function watchNotice(rt,claim) {
  const {task,changes,count}=claim;
  const total = count ?? changes.length;
  let linkSpace=600;
  const lines = changes.slice(0,5).map(item => {
    const label=(item.kind==='revised'?'修订 · ':'新增 · ')+item.title;
    if (!item.link || item.link===task.url || item.link.length>linkSpace) return label;
    linkSpace-=item.link.length;
    return label+'\n'+item.link;
  });
  if (total > lines.length) lines.push('本批共 '+total+' 项，原会话可查询最近的变化。');
  return [task.wording||plannerOpening(rt,'update',claim),...lines,'来源 '+task.url].filter(Boolean).join('\n');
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
