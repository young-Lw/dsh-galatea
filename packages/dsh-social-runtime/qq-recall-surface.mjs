// DSH derives each request from its append-only session. Track live admission by
// stable DSH message ID so a QQ recall can shadow only its own completed turn.
const inputKind = 'plugin:dsh-social-onebot';
const maxBindings = 24;
const maxAgeMs = 10 * 60_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class QQRecallSurface {
  states = new WeakMap();

  constructor(bridge) {
    this.bridge = bridge;
  }

  remember(chat, pending, message) {
    const row = pending?.sources?.[0], scope = chat.ref.key;
    if (!row || pending.sources.length !== 1 || row.direction !== 'in' || (row.channel && row.channel !== 'qq') ||
        pending.source?.messageId !== row.messageId || pending.activity || pending.internalVideo || pending.proactive ||
        !/^(?:private|group):[1-9]\d{4,14}$/.test(scope) || !/^-?\d{1,24}$/.test(String(row.messageId)) ||
        message.source?.kind !== inputKind || !uuid.test(message.id) ||
        typeof chat.agent.runMaintenance !== 'function' || !chat.agent.session?.surface) return;
    let state = this.states.get(chat);
    if (!state) {
      state = {session:chat.agent.session, bindings:new Map(), turn:null};
      this.states.set(chat,state);
    }
    if (state.session !== chat.agent.session) return;
    const now = Date.now();
    for (const [id, binding] of state.bindings) {
      if (binding.expiresAt <= now) state.bindings.delete(id);
    }
    if (state.bindings.size >= maxBindings) state.bindings.delete(state.bindings.keys().next().value);
    state.bindings.set(String(row.messageId), {id:message.id, expiresAt:now+maxAgeMs});
  }

  observe(chat, session, event) {
    const state = this.states.get(chat);
    if (!state || state.session !== session || !Number.isSafeInteger(event.seq)) return;
    const {type, data, seq} = event;
    if (type === 'turn/start') {
      state.turn = {number:data.turn, last:seq, nodes:[], safe:true, step:null};
      return;
    }
    const turn = state.turn;
    if (!turn) return;
    if (seq !== turn.last+1) turn.safe = false;
    turn.last = seq;
    if (type === 'turn/end') {
      state.turn = null;
      if (turn.safe && turn.binding && turn.step === 'closed' && data.turn === turn.number) {
        turn.binding.range = {nodes:turn.nodes, generation:session.surface.contentGeneration};
      }
      return;
    }
    if (!turn.safe) return;
    if (type === 'step/start' || type === 'step/end') {
      const opening = type === 'step/start';
      if (data.step !== 1 || data.turn !== turn.number || turn.step !== (opening ? null : 'open')) turn.safe = false;
      turn.step = opening ? 'open' : 'closed';
    } else if (type === 'user/message') {
      const binding = [...state.bindings.values()].find(item => item.id === data.id);
      if (turn.step !== 'open' || turn.binding || !binding || data.source?.kind !== inputKind || event.surfaceOp !== 'append') {
        turn.safe = false;
        return;
      }
      turn.binding = binding;
      turn.nodes.push(seq);
    } else if (type === 'assistant/message') {
      const plain = data.message?.content?.every(block => block.type === 'text' || block.type === 'thinking' || block.type === 'reasoning');
      if (turn.step !== 'open' || !turn.binding || !plain || data.turn !== turn.number || event.surfaceOp !== 'append' || turn.nodes.length !== 1) turn.safe = false;
      else turn.nodes.push(seq);
    } else if (type.startsWith('tool/') || type.startsWith('compaction/') ||
        (turn.binding && event.surfaceOp !== undefined)) {
      turn.safe = false;
    }
  }

  notice(scope, messageId) {
    const chat = this.bridge.chats.get(scope), state = this.states.get(chat);
    const binding = state?.bindings.get(String(messageId));
    if (!binding || binding.withdrawn || binding.expiresAt <= Date.now()) return;
    binding.withdrawn = true;
    // A notice can arrive while the exact old response is still streaming.
    // The next dispatch also retries if another maintenance task got here first.
    this.flush(chat);
    if (state.bindings.has(String(messageId))) {
      chat.agent.whenIdle?.().then(() => this.flush(chat)).catch(() => {});
    }
  }

  flush(chat) {
    const state = this.states.get(chat);
    if (!state || this.bridge.stopped || this.bridge.chats.get(chat.ref.key) !== chat ||
        state.session !== chat.agent.session || chat.agent.status !== 'idle') return;
    const todo = [...state.bindings].filter(([, item]) => item.withdrawn && item.range && item.expiresAt > Date.now());
    if (!todo.length) return;
    // runMaintenance claims the true idle phase synchronously. A followup racing
    // with it remains in the ordinary DSH inbox until the task has finished.
    try {
      const work = chat.agent.runMaintenance(async signal => {
        for (const [id,item] of todo) {
          if (signal.aborted) return;
          state.bindings.delete(id);
          const {session} = state, {nodes,generation} = item.range;
          const current = session.surface.nodes, index = current.indexOf(nodes[0]);
          if (session.surface.contentGeneration !== generation || index < 0 ||
              !nodes.every((seq,i) => current[index+i] === seq)) continue;
          const marker = this.bridge.sdk.createUserMessage({
            source:{kind:'plugin:qq-recall'}, content:[{type:'text',text:'[QQ 撤回] 这条消息及据此产生的答复已失效。'}],
          });
          session.append('user/message',marker,{
            surfaceOp:{op:'replace',startSeq:nodes[0],endSeq:nodes.at(-1)},sourceEventSeqs:nodes,
          });
          // This was our own verified replacement. Other tracked turns still
          // recheck their exact live nodes, including for a second recall.
          for (const other of state.bindings.values()) {
            if (other.range?.generation === generation) other.range.generation = session.surface.contentGeneration;
          }
          if (this.bridge.social?.health) this.bridge.social.health.lastQQRecallSurface = {stage:'shadowed',at:Date.now()};
        }
      });
      void work.catch(() => {});
    } catch { /* Another operation owns the agent; the existing recall hint applies. */ }
  }
}
