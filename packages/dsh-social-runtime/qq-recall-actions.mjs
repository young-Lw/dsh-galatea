import { qqReplySources } from './user-collections.mjs';
import { addTurnPacket } from './turn-batch.mjs';

// Only the next input from the same person can inherit a withdrawal. Expiry is
// passive: it never enqueues a reply or resurrects an abandoned draft.
const FOLLOWUP_MS = 90_000;
const MAX_ENTRIES = 256;
const actionKey = (scope, qq) => scope + '/' + qq;
const receiptKey = (scope, id) => scope + '/' + id;
const hint = '\n[QQ 会话动作] 这位发言人前一条消息已撤回。按新发的内容理解，如果换了话题就只聊新话题。不要转述或猜测撤回的原话。';

function boundedSet(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_ENTRIES) map.delete(map.keys().next().value);
}

export class QQRecallActions {
  windows = new Map();
  recentReceipts = new Map();
  revision = 0;

  withdrawn(scope, row) {
    return row?.channel !== 'browser' && (this.recentReceipts.has(receiptKey(scope, row?.messageId)) ||
      qqReplySources(row).some(id=>this.recentReceipts.has(receiptKey(scope,id))));
  }

  notice(scope, messageId, row, { duplicate, latest, addressed, now = Date.now() }) {
    this.revision++;
    const id = receiptKey(scope, messageId);
    const seen = this.recentReceipts.has(id);
    boundedSet(this.recentReceipts, id, true);
    if (seen || duplicate || !row || row !== latest || row.direction !== 'in' || row.channel === 'browser') return;
    boundedSet(this.windows, actionKey(scope, row.qq), { until:now + FOLLOWUP_MS, after:row.seq,
      withdrawnId:messageId, addressed, nextId:null });
  }

  window(scope, qq, now = Date.now()) {
    const key = actionKey(scope, qq), entry = this.windows.get(key);
    if (entry && now < entry.until) return entry;
    this.windows.delete(key);
  }

  capture(scope, row) {
    if (row.channel === 'browser' || row.direction !== 'in') return;
    const entry = this.window(scope, row.qq);
    if (entry && entry.nextId === null && row.seq > entry.after && row.messageId !== entry.withdrawnId)
      entry.nextId = row.messageId;
  }

  waiting(scope, latest, now = Date.now()) {
    const entry = latest && this.window(scope, latest.qq, now);
    return Boolean(entry && entry.nextId === null && entry.withdrawnId === latest.messageId);
  }

  continues(scope, qq, messageId) {
    const entry = this.window(scope, qq);
    return Boolean(entry?.addressed && entry.nextId === String(messageId));
  }

  takeHint(scope, sources) {
    return sources.some(row => row?.messageId && row.channel !== 'browser' &&
      this.window(scope, row.qq)?.nextId === row.messageId) ? hint : '';
  }
}

export function hasRecalledInput(turn, id) {
  const rows = turn?.sources ?? (turn?.source ? [turn.source] : []);
  return rows.some(row => row?.channel !== 'browser' &&
    (row?.messageId === id || row?.replyToMessageId === id));
}

// Rebuild before dispatch. A legacy merged job has no per-message media map,
// so omit its attachments when any source was withdrawn.
export function retainQQInputs(job, excluded, cfg, now = Date.now(), {preserveQuotes = false} = {}) {
  const keep = row => !excluded.has(String(row?.messageId));
  const incoming = job.sources ?? (job.source ? [job.source] : []);
  const kept = incoming.filter(keep);
  const lostQuote = row => !preserveQuotes && excluded.has(row?.replyToMessageId);
  if (kept.length === incoming.length && !kept.some(lostQuote)) return true;
  if (!kept.length) return false;
  if (job.packets) {
    job.packets = job.packets.filter(packet => keep(packet.source));
    for (const packet of job.packets) if (lostQuote(packet.source)) {
      packet.text = packet.source.directText ?? packet.source.text;
      packet.blocks = [];
      packet.parts = [];
    }
    addTurnPacket(job, job.packets.at(-1), cfg, [], now);
  } else {
    job.sources = kept;
    job.source = kept.at(-1);
    job.text = kept.map(row => row.text).join('\n').slice(-6000);
    job.blocks = [];
    job.parts = [];
    job.hasVoice = kept.some(row => row.voice);
  }
  return true;
}
