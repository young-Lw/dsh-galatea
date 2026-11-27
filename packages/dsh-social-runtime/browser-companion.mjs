// Page changes nominate an existing social opportunity. The browser snapshot and
// its title/text never enter the opportunity ledger or regular model history.
import { createHash } from 'node:crypto';
import { BROWSER_LIVE_IMAGE_MAX_AGE_MS } from './browser-visual-evidence.mjs';
const QQ = /^[1-9]\d{4,14}$/;
const FIRST_SCROLL_MS = 45_000;
const MAX_SCROLL_CHECKS = 3;

function pageTerms(text) {
  const value = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2200);
  const terms = new Set();
  for (let index = 0; index + 2 < value.length; index++) terms.add(value.slice(index, index + 3));
  return terms;
}

function hasNewText(before, after) {
  const fresh = [...after].filter(term => !before.has(term)).length;
  return fresh >= 18 && fresh >= Math.ceil(after.size * .2);
}

function visualIdentity(row, at) {
  const frame = row.visual && row.frames?.at(-1);
  if (!frame || at < frame.at || at - frame.at > BROWSER_LIVE_IMAGE_MAX_AGE_MS) return '';
  return createHash('sha256').update(frame.image.data).digest('hex');
}

const prompts = {
  start: '主人刚在浏览器打开这页陪读。只在这页上有具体、自然的话可接时，说一句开场。可以简单聊这页看得到的细节，也可以沉默；不催对方回应。',
  update: '主人还在翻同一页且没接话。只有这次眼前的新内容有值得说的一点才接一句，可以说具体观察或自然感受；没有就沉默，别催人。',
};

export function createBrowserCompanion(rt, { reply, now = Date.now, random = Math.random } = {}) {
  let lease;
  let pending;
  let closed = false;

  function currentPage(id, pageRevision) {
    const broker = rt.browserShare, owner = rt.identity?.ownerQQ;
    const row = broker?.rows.get(id);
    return !closed && !rt.closed && QQ.test(owner ?? '') && broker?.liveId === id &&
      broker.policy().enabled && row?.chat === true && row.owner === owner &&
      row.pageRevision === pageRevision && row.expiresAt > now() &&
      row.revision === broker.revision(owner) ? row : null;
  }

  function latestInbound(key, owner) {
    return rt.store.recent(key, 200).reduce((latest, row) => row.direction === 'in' && row.qq === owner
      && Number.isSafeInteger(row.seq) ? Math.max(latest, row.seq) : latest, 0);
  }

  async function respond(row, window, kind, controller) {
    const { expansion } = rt, { key, owner, generation, through } = window;
    let slot;
    let model = false;
    let wire = false;
    let terminal = 'browser-cancelled';
    const stillReading = () => !controller.signal.aborted && lease === window &&
      Boolean(currentPage(row.id, row.pageRevision)) && rt.contextGeneration(key) === generation &&
      !rt.browserShare.panel?.hasUserQuestion?.(row.id) &&
      latestInbound(key, owner) <= through;
    try {
      if (typeof reply !== 'function' || !expansion || !stillReading() ||
          expansion.proactiveGate(key, { origin: 'event' })) return false;
      if (!await expansion.cross.isFriend(owner) || !stillReading()) return false;
      const chat = await rt.bridge.ensureChat({ key, kind: 'private', id: owner });
      const sessionId = String(chat?.agent?.session?.id ?? '');
      if (!stillReading() || !sessionId || !rt.acceptsSession(key, sessionId) ||
          chat?.ref.kind !== 'private' || chat.ref.key !== key || String(chat.ref.id) !== owner) return false;
      slot = expansion.claimProactive(key, 'event', { early: true });
      if (!slot) return false;
      const canSend = turn => stillReading() && String(chat?.agent?.session?.id) === sessionId &&
        rt.acceptsSession(key, sessionId) && (!turn || rt.active.get(key) === turn) &&
        expansion.schedule.isClaimed(slot) && !expansion.proactiveGate(key, { slot, pending: turn });
      const beforeModel = turn => !model && canSend(turn) &&
        (row.chatTarget !== 'browser' || rt.browserShare.panel?.canOffer(row.id)) && (model = expansion.schedule.noteModelRequest(slot));
      const beforeSend = turn => model && !wire && canSend(turn) &&
        expansion.schedule.noteSelection(slot) && (wire = expansion.schedule.noteWire(slot));
      if (!canSend()) return false;
      const result = await reply({ key, chat, canSend, beforeModel, beforeSend, signal: controller.signal,
        request: { ids: [row.id], pageRevision: row.pageRevision, question: prompts[kind], proactive: true,
          ...(row.chatTarget === 'browser' ? {outlet:'browser'} : {}) } });
      const status = typeof result === 'string' ? result : result?.status;
      terminal = wire ? status === 'sent' ? 'success' : 'unknown-delivery'
        : status === 'skipped' ? 'model-skip' : status === 'failed' ? 'browser-failed' : 'browser-cancelled';
      return terminal === 'success';
    } catch {
      terminal = wire ? 'unknown-delivery' : 'browser-failed';
      return false;
    } finally {
      if (slot) expansion.schedule.complete(slot, terminal);
    }
  }

  async function offer({ id, pageRevision, kind } = {}) {
    if (kind === 'stop') {
      if (lease?.id === id) {
        lease = undefined;
        pending?.controller.abort();
      }
      return false;
    }
    if (!['start','continue','update','panel-open'].includes(kind)) return false;
    const row = currentPage(id, pageRevision);
    if (!row) return false;
    const key = 'private:' + row.owner;
    const at = now();
    const terms = pageTerms(row.text);
    const visual = visualIdentity(row, at);
    let opening = kind === 'start';
    if (kind === 'start' || kind === 'continue') {
      if (lease?.id === id) return false;
      pending?.controller.abort();
      lease = { id, key, owner: row.owner, generation: rt.contextGeneration(key), through: latestInbound(key, row.owner),
        terms, visual, awaitingVisual: kind === 'start' && row.visual === true && !visual, lastCheck: at, scrollChecks: 0, scrollUsed: false };
      if (kind === 'continue') return false;
      if (row.chatTarget === 'browser') lease.awaitingPanel = true;
      if (lease.awaitingVisual || lease.awaitingPanel) return false;
    } else if (kind === 'panel-open') {
      if (lease?.id !== id || !lease.awaitingPanel || row.chatTarget !== 'browser') return false;
      lease.awaitingPanel = false;
      if (visual && lease.awaitingVisual) { lease.visual = visual; lease.awaitingVisual = false; }
      if (lease.awaitingVisual || at - lease.lastCheck > 20000) return false;
      opening = true;
    } else {
      if (lease?.id !== id) return false;
      if (pending?.pageRevision !== pageRevision) pending?.controller.abort();
      if (row.chatTarget === 'browser' && !rt.browserShare.panel?.canOffer(id)) return false;
      if (lease.awaitingVisual) {
        if (!visual || latestInbound(key, row.owner) > lease.through ||
            rt.contextGeneration(key) !== lease.generation) return false;
        lease.awaitingVisual = false;
        lease.visual = visual;
        lease.terms = terms;
        lease.lastCheck = at;
        opening = true;
      } else {
      if (pending || lease.scrollUsed || lease.scrollChecks >= MAX_SCROLL_CHECKS ||
          at - lease.lastCheck < FIRST_SCROLL_MS || latestInbound(key, row.owner) > lease.through ||
          !(hasNewText(lease.terms, terms) || visual && visual !== lease.visual)) return false;
      lease.terms = terms;
      lease.visual = visual;
      lease.lastCheck = at;
      lease.scrollChecks++;
      const related = rt.psyche?.interested(row.title + ' ' + row.text);
      if (random() >= (related ? .42 : .22)) return false;
      lease.scrollUsed = true;
      }
    }
    if (pending || !terms.size && !visual) return false;
    const controller = new AbortController();
    const current = { controller, pageRevision };
    pending = current;
    try { return await respond(row, lease, opening ? 'start' : 'update', controller); }
    finally { if (pending === current) pending = undefined; }
  }

  return { offer, close() { closed = true; lease = undefined; pending?.controller.abort(); } };
}
