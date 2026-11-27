// Forward OneBot 11 transport. It has no agent, memory, filesystem or model
// access. Only the host supplies actions; no general transport tool is exposed.
import { randomUUID } from 'node:crypto';
import { validateOneBotUrl } from './onebot-config.mjs';

const ID = /^[1-9]\d{4,14}$/;
const error = code => Object.assign(new Error(code), { code });
const RETCODES = new Set([0, 1, 100, 102, 103, 104, 1400, 1401, 1403, 1404, 1500]);
export class OneBotConnection {
  constructor(opts) {
    this.opts = opts; this.pending = new Map(); this.socket = undefined;
    this.stopped = true; this.selfId = ''; this.generation = 0; this.attempts = 0;
    this.status = { transport: 'stopped', identity: 'unverified', selfId: '', lastEventAt: null, lastConfirmedSendAt: null, lastError: null };
    this.WebSocket = opts.WebSocket; this.seenEvents = new Map();
  }
  get connected() { return !this.stopped && this.socket?.readyState === 1; }
  snapshot() { return { ...this.status }; }
  report(patch = {}) { Object.assign(this.status, patch); try { this.opts.onStatus?.(this.connected, this.snapshot()); } catch {} }
  async start() {
    if (!this.stopped) return;
    this.stopped = false; const generation = ++this.generation;
    this.startedAt = Date.now(); this.report({ transport: 'connecting', lastError: null });
    try {
      validateOneBotUrl(this.opts.url ?? '');
      if (this.opts.mode && this.opts.mode !== 'forward') throw error('ONEBOT_FORWARD_ONLY');
      if (!this.WebSocket) this.WebSocket = (await import('ws')).WebSocket;
      if (this.stopped || this.generation !== generation) return;
      this.connect(generation);
    } catch (e) {
      this.stopped = true;
      this.report({ transport: 'error', lastError: e?.code === 'ERR_MODULE_NOT_FOUND' ? 'ONEBOT_DEPENDENCY_UNAVAILABLE' : 'ONEBOT_CONFIG_INVALID' });
    }
  }
  async stop() {
    this.stopped = true; ++this.generation;
    clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined;
    const socket = this.socket; this.socket = undefined;
    this.rejectPending('ONEBOT_DELIVERY_UNKNOWN');
    this.selfId = ''; this.report({ transport: 'stopped', identity: 'unverified', selfId: '' });
    if (socket) { try { socket.close(); } catch {} try { socket.terminate?.(); } catch {} }
  }
  async reconfigure(patch) {
    await this.stop(); Object.assign(this.opts, patch); this.attempts = 0; await this.start();
  }
  connect(generation) {
    if (this.stopped || generation !== this.generation) return;
    if (!(this.opts.url ?? '').trim()) { this.report({ transport: 'unconfigured' }); return; }
    const headers = {}; if (this.opts.accessToken) headers.authorization = 'Bearer ' + this.opts.accessToken;
    let socket;
    try { socket = new this.WebSocket(this.opts.url, { headers, followRedirects: false, handshakeTimeout: 10000, maxPayload: 32 * 1024 * 1024 }); }
    catch { this.report({ transport: 'error', lastError: 'ONEBOT_CONNECT_FAILED' }); this.scheduleReconnect(generation); return; }
    this.socket = socket;
    const current = () => !this.stopped && generation === this.generation && this.socket === socket;
    socket.on('open', () => {
      if (!current()) { try { socket.close(); } catch {} return; }
      this.attempts = 0; this.selfId = ''; this.connectedAt = Date.now();
      this.report({ transport: 'connected', identity: 'unverified', selfId: '', lastError: null });
      void this.learnSelfId(socket, generation);
    });
    socket.on('message', data => { if (current()) this.onMessage(data, socket, generation); });
    socket.on('error', () => { if (current()) this.report({ lastError: 'ONEBOT_CONNECT_FAILED' }); });
    socket.on('unexpected-response', (_request, response) => {
      if (!current()) return;
      this.report({ lastError: [401, 403].includes(response?.statusCode) ? 'ONEBOT_AUTH_REJECTED' : 'ONEBOT_HANDSHAKE_REJECTED' });
      response?.resume?.(); try { socket.terminate?.(); } catch {}
    });
    socket.on('close', () => {
      if (this.socket !== socket || generation !== this.generation) return;
      this.socket = undefined; this.selfId = '';
      this.rejectPending('ONEBOT_DELIVERY_UNKNOWN');
      this.report({ transport: 'disconnected', identity: 'unverified', selfId: '' });
      if (!this.stopped) this.scheduleReconnect(generation);
    });
  }
  scheduleReconnect(generation) {
    if (this.stopped || generation !== this.generation || this.reconnectTimer) return;
    this.attempts++;
    const max = Number(this.opts.reconnectMaxAttempts) || 0;
    if (max > 0 && this.attempts > max) { this.report({ transport: 'reconnect-exhausted' }); return; }
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = undefined; this.connect(generation); }, Math.min(60000, 2000 * 2 ** Math.min(this.attempts - 1, 5)));
    this.reconnectTimer.unref?.();
  }
  rejectPending(code) {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error(code)); }
    this.pending.clear();
  }
  async call(action, params = {}, timeoutMs = 20000) {
    if (!this.connected) throw error('ONEBOT_NOT_CONNECTED');
    if (action !== 'get_login_info' && this.status.identity !== 'verified') throw error('ONEBOT_IDENTITY_UNVERIFIED');
    if (!/^[a-z][a-z0-9_]{0,80}$/.test(action) || !params || typeof params !== 'object' || Array.isArray(params)) throw error('ONEBOT_ACTION_INVALID');
    if (this.pending.size >= 64) throw error('ONEBOT_TOO_MANY_PENDING');
    const socket = this.socket, echo = randomUUID(), payload = JSON.stringify({ action, params, echo });
    if (Buffer.byteLength(payload) > 32 * 1024 * 1024) throw error('ONEBOT_ACTION_TOO_LARGE');
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(echo); reject(error('ONEBOT_DELIVERY_UNKNOWN')); }, Math.max(10, Math.min(60000, Number(timeoutMs) || 20000)));
      timer.unref?.(); this.pending.set(echo, { resolve, reject, timer, action, socket });
    });
    const failed = () => { const p = this.pending.get(echo); if (!p) return; this.pending.delete(echo); clearTimeout(p.timer); p.reject(error('ONEBOT_DELIVERY_UNKNOWN')); };
    try { socket.send(payload, err => { if (err) failed(); }); } catch { failed(); }
    return promise;
  }
  acceptIdentity(id) {
    const value = String(id ?? ''); if (!ID.test(value)) return false;
    const expected = String(this.opts.botQQ ?? '');
    if ((expected && value !== expected) || (this.selfId && value !== this.selfId)) {
      this.report({ identity: 'mismatch', lastError: 'ONEBOT_ACCOUNT_MISMATCH' }); return false;
    }
    this.selfId = value; this.report({ identity: 'verified', selfId: value }); return true;
  }
  onMessage(raw, socket = this.socket, generation = this.generation) {
    if (this.stopped || socket !== this.socket || generation !== this.generation) return;
    let frame;
    try { if (Buffer.byteLength(raw) > 32 * 1024 * 1024) return; frame = JSON.parse(raw.toString()); } catch { return; }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return;
    if (frame.echo !== undefined && frame.echo !== null) {
      const echo = String(frame.echo), p = this.pending.get(echo);
      if (!p || p.socket !== socket) return;
      this.pending.delete(echo); clearTimeout(p.timer);
      // A missing status AND code, async acknowledgement or malformed success
      // is not a final receipt. Never promote it to a successful send.
      const success = (frame.status === 'ok' && (frame.retcode === undefined || frame.retcode === 0)) || (frame.status === undefined && frame.retcode === 0);
      if (!success) {
        const code = frame.status === 'async' || frame.retcode === 1 ? 'ONEBOT_DELIVERY_UNKNOWN' : RETCODES.has(frame.retcode) ? 'ONEBOT_ACTION_REJECTED' : 'ONEBOT_RECEIPT_INVALID';
        const failure = error(code);
        if (frame.status === 'failed' && Number.isSafeInteger(frame.retcode)) failure.retcode = frame.retcode;
        this.report({ lastError: code }); p.reject(failure); return;
      }
      if (/^send_(?:msg|private_msg|group_msg)$/.test(p.action) && /^-?\d{1,24}$/.test(String(frame.data?.message_id ?? '')))
        this.report({ lastConfirmedSendAt: new Date().toISOString(), lastError: null });
      p.resolve(frame.data); return;
    }
    if (!['message', 'notice', 'request', 'meta_event'].includes(frame.post_type)) return;
    if (frame.self_id !== undefined && !this.acceptIdentity(frame.self_id)) return;
    if (!this.selfId || this.status.identity !== 'verified') return;
    if (frame.post_type === 'message') {
      if (!['private', 'group'].includes(frame.message_type) || !ID.test(String(frame.user_id ?? '')) ||
          (frame.message_type === 'group' && !ID.test(String(frame.group_id ?? '')))) return;
      if (!/^-?\d{1,24}$/.test(String(frame.message_id ?? ''))) return;
      // This driver does not replay offline messages or fetch history to execute.
      if (Number.isFinite(frame.time) && frame.time * 1000 < (this.connectedAt ?? this.startedAt) - 5000) return;
      const eventId = [this.selfId, frame.message_type, frame.group_id ?? '', frame.user_id, frame.message_id].join(':');
      if (this.seenEvents.has(eventId)) return;
      this.seenEvents.set(eventId, Date.now());
      for (const [id, at] of this.seenEvents) { if (this.seenEvents.size <= 4000 && Date.now() - at < 1800000) break; this.seenEvents.delete(id); }
      this.report({ lastEventAt: new Date().toISOString() });
    }
    try { const result = this.opts.onEvent?.(frame); result?.catch?.(() => this.report({ lastError: 'ONEBOT_EVENT_FAILED' })); }
    catch { this.report({ lastError: 'ONEBOT_EVENT_FAILED' }); }
  }
  async learnSelfId(socket, generation) {
    try {
      const info = await this.call('get_login_info', {}, 5000);
      if (socket === this.socket && generation === this.generation && !this.stopped) this.acceptIdentity(info?.user_id);
    } catch { /* Compatible implementations can confirm self_id on an event. */ }
  }
}
