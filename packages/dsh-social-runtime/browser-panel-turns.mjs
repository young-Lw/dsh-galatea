import { randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LIMIT = 32;
const bad = code => ({ ok: false, code });

// All entries, including failed request IDs, belong to exactly one live
// document. A lost response may be polled again but never regenerates a turn.
export class BrowserPanelTurns {
  constructor(broker) {
    this.broker = broker;
    this.turns = new Map();
    this.panelSeenAt = -Infinity;
  }

  clear() {
    for (const turn of this.turns.values()) {
      turn.claim?.controller.abort();
      this.release(turn);
    }
    this.turns.clear();
    this.last = undefined;
    this.panelSeenAt = -Infinity;
  }

  release(turn) {
    if (turn.claim) this.broker.claims.delete(turn.claim);
    turn.claim = null;
    delete turn.result;
  }

  current(turn) {
    const broker = this.broker;
    return this.turns.get(turn.requestId) === turn && broker.liveId === turn.id &&
      broker.generation(turn.key) === turn.generation && (!turn.claim || broker.current(turn.claim)) &&
      (!turn.result?.current || turn.result.current());
  }

  view(turn) {
    if (!turn) return { ok: true, turn: null };
    if (!this.current(turn)) return bad('SHARE_CHANGED');
    const {requestId,state,question,proactive} = turn;
    return { ok: true, turn: { requestId, state, ...(question ? {question} : {}),
      ...(proactive ? {proactive:true} : {}), ...(turn.text ? {text:turn.text} : {}) } };
  }

  busy() { return this.last?.state === 'pending' || this.last?.state === 'ready'; }

  hasUserQuestion(id) {
    return this.broker.liveId === id && [...this.turns.values()].some(turn => !turn.proactive);
  }

  open(id, requestId, question, proactive = false) {
    const broker = this.broker;
    const claim = broker.claimRows([id]);
    const owner = claim.rows[0].owner, key = 'private:' + owner;
    const turn = {id, requestId, state:'pending', question, key, owner, proactive,
      generation:broker.generation(key), claim};
    this.turns.set(requestId, turn);
    this.last = turn;
    return turn;
  }

  canOffer(id) {
    return this.broker.liveId === id && this.broker.rows.get(id)?.chatTarget === 'browser' &&
      this.broker.now() - this.panelSeenAt < 6000 && !this.busy() && this.turns.size < LIMIT;
  }

  // The existing proactive ledger claims the sole opportunity. A ready turn is
  // only a handoff to the panel. The ledger counts success on an actual ACK.
  deliver(id, text, signal, beforeWire) {
    if (!this.canOffer(id) || signal.aborted || !beforeWire()) return Promise.resolve(false);
    const turn = this.open(id, randomUUID(), '', true);
    turn.text = text;
    turn.state = 'ready';
    const expiry = AbortSignal.any([signal, turn.claim.controller.signal, AbortSignal.timeout(8000)]);
    return new Promise(resolve => {
      const stop = () => {
        if (turn.state !== 'displayed') { turn.state = 'failed'; delete turn.text; }
        delete turn.finish;
        this.release(turn);
        resolve(false);
      }
      turn.finish = () => { expiry.removeEventListener('abort', stop); delete turn.finish; resolve(true); };
      expiry.addEventListener('abort', stop, {once:true});
      if (expiry.aborted) stop();
    });
  }

  handle(request, policy) {
    const {op,id,requestId,text} = request;
    const submit = op === 'panel-submit', ack = op === 'panel-ack', broker = this.broker;
    if (Object.keys(request).some(k=>!['op','id','requestId',...(submit ? ['text'] : [])].includes(k)) ||
        !/^[a-f0-9]{8}$/.test(typeof id === 'string' ? id : '') ||
        ((submit || ack || requestId !== undefined) && !(typeof requestId === 'string' && UUID.test(requestId))) ||
        (submit && (typeof text !== 'string' || !text.trim() || text.length > 600 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)))) return bad('BAD_REQUEST');
    if (!policy.enabled) return bad('DISABLED');
    if (broker.liveId !== id || !broker.rows.has(id)) return bad('SHARE_CHANGED');
    const previous = requestId ? this.turns.get(requestId) : this.last;
    const opening = !Number.isFinite(this.panelSeenAt);
    this.panelSeenAt = broker.now();
    if (opening && op === 'panel-poll' && !previous) broker.liveEvent('panel-open',broker.rows.get(id));
    const active = this.last;
    if (this.busy() && !this.current(active)) {
      active.state = 'failed';
      active.claim?.controller.abort();
      this.release(active);
      delete active.text;
    }
    if (!submit) {
      if (ack && !previous) return bad('SHARE_CHANGED');
      if (ack && previous?.state === 'ready') {
        if (!this.current(previous)) return bad('SHARE_CHANGED');
        previous.state = 'displayed'; // Commit the receipt before any callback can re-enter.
        if (!previous.proactive) {
          broker.recordDialogue(previous.claim, previous.generation, {question:previous.question,
            answer:previous.text, sourceIds:previous.result?.sourceIds ?? []});
        }
        try {
          broker.onPanelDisplayed?.({key:previous.key,owner:previous.owner,requestId,kind:previous.proactive?'proactive':'reply'});
        }
        catch { this.reportSaveFailure('display_receipt'); }
        try { previous.result?.onDisplay?.(); }
        catch { this.reportSaveFailure('confirmed_learning'); }
        finally { previous.finish?.(); this.release(previous); }
      }
      return this.view(previous);
    }
    if (previous) return previous.question === text.trim() && !previous.proactive ? this.view(previous) : bad('BAD_REQUEST');
    if (this.busy()) return bad('PANEL_BUSY');
    if (this.turns.size >= LIMIT) return bad('PANEL_LIMIT');
    if (typeof broker.onPanelTurn !== 'function') return bad('BRIDGE_ERROR');
    const turn = this.open(id, requestId, text.trim());
    const signal = AbortSignal.any([turn.claim.controller.signal, AbortSignal.timeout(60000)]);
    const failTurn = () => {
      if (turn.state !== 'pending') return;
      turn.state = 'failed';
      this.release(turn);
    };
    signal.addEventListener('abort', failTurn, {once:true});
    // Return immediately to the short-lived native messaging process. Model
    // work belongs to the lease and survives an individual poll disconnection.
    Promise.resolve().then(() => {
      if (signal.aborted || !this.current(turn)) return;
      return broker.onPanelTurn({id,requestId,key:turn.key,owner:turn.owner,question:turn.question,
        generation:turn.generation,claim:turn.claim,signal});
    }).then(result => {
      if (turn.state !== 'pending') return;
      if (!result || typeof result.text !== 'string' || !result.text.trim() || !this.current(turn)) { failTurn(); return; }
      turn.result = result;
      if (!this.current(turn)) { failTurn(); return; }
      turn.text = result.text.trim().slice(0,4000);
      turn.state = 'ready';
    }).catch(failTurn).finally(() => signal.removeEventListener('abort',failTurn));
    return this.view(turn);
  }

  reportSaveFailure(stage) {
    try { this.broker.onPanelSaveFailure(stage); } catch { /* Diagnostic failures cannot undo display. */ }
  }
}
