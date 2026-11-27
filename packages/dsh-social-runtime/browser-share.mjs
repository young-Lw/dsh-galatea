import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { lookup } from 'node:dns/promises';
import { directText, isForwarded } from './inbound-content.mjs';
import { BrowserPanelTurns } from './browser-panel-turns.mjs';
import { createAvatarReader } from './qq-avatars.mjs';

const ID = /^[a-f0-9]{8}$/;
const TOKEN = /^[a-f0-9]{64}$/;
const QQ = /^[1-9]\d{4,14}$/;
const MAX_PACKET = 512 * 1024 + 128;
const LIFETIME = 15 * 60 * 1000;
const MAX_PAGES = 20;
const LIVE_DIALOGUE_TURNS = 4;
const LIVE_DIALOGUE_CHARS = 1600;
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const hasOnly = (value, keys) => isRecord(value) && Object.keys(value).every(key => keys.includes(key));
const fail = code => ({ ok: false, code });

const blockedAddresses = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blockedAddresses.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blockedAddresses.addSubnet(address, prefix, 'ipv6');
}

async function publicHost(host) {
  const addresses = await lookup(host, { all: true, verbatim: true });
  return addresses.length > 0 && addresses.every(({ address }) => {
    const family = net.isIP(address);
    if (family === 4) return !blockedAddresses.check(address, 'ipv4');
    return family === 6 && /^[23][a-f\d]{3}:/i.test(address) && !blockedAddresses.check(address, 'ipv6');
  });
}

function publicPageUrl(value) {
  if (typeof value !== 'string' || value.length > 1024) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
        !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]+$/i.test(url.hostname) ||
        /\.(?:local|localhost|internal|lan|test|invalid|onion|home|corp)$/i.test(url.hostname) ||
        /^(?:login|passport|checkout|cashier|payment|trade|order|accounts?|oauth|security)\./i.test(url.hostname)) return null;
    const pathname = decodeURIComponent(url.pathname);
    if (/(?:^|[/.?&=_-])(?:login|signin|passport|auth|oauth|checkout|cashier|payment|pay|orders?|addresses|account|security|cart)(?:[/.?&=_-]|$)/i.test(pathname)) return null;
    return url;
  } catch {
    return null;
  }
}

function validText(value, max) {
  return typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

// Read the image dimensions from a bounded JPEG header. Attachment admission still
// performs the host's normal media checks before the model can receive the bytes.
export function shareImage(value) {
  if (!hasOnly(value, ['mime', 'data']) || value.mime !== 'image/jpeg' || typeof value.data !== 'string' ||
      value.data.length > 500000 || !/^[a-zA-Z\d+/]+={0,2}$/.test(value.data)) return null;
  const bytes = Buffer.from(value.data, 'base64');
  if (bytes.toString('base64') !== value.data || bytes.length < 12 ||
      bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
  for (let at = 2; at + 4 <= bytes.length;) {
    if (bytes[at++] !== 0xff) return null;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (at + 2 > bytes.length) return null;
    const size = bytes.readUInt16BE(at);
    if (size < 2 || at + size > bytes.length || marker === 0xda || marker === 0xd9) return null;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
      const height = bytes.readUInt16BE(at + 3), width = bytes.readUInt16BE(at + 5);
      if (width && height && Math.max(width, height) <= 1280) {
        return { mime: value.mime, data: value.data, width, height };
      }
      return null;
    }
    at += size;
  }
  return null;
}

export function sharePairingPath(adminRoot, localAppData = process.env.LOCALAPPDATA) {
  if (!adminRoot || !localAppData) return null;
  const id = crypto.createHash('sha256').update(path.resolve(adminRoot).toLowerCase()).digest('hex').slice(0, 24);
  return path.join(localAppData, 'dsh-social-browser-share', id, 'pairing.json');
}

function readPairing(file) {
  if (!file) return null;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 256 ||
        fs.realpathSync.native(file).toLowerCase() !== path.resolve(file).toLowerCase()) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return hasOnly(value, ['token']) && typeof value.token === 'string' && TOKEN.test(value.token) ? value.token : null;
  } catch {
    return null;
  }
}

export function parseBrowserShareQuestion(source) {
  if (isForwarded(source)) return null;
  const text = directText(source).trim();
  const single = /^看共享[ \t]+([a-f0-9]{8})(?:[\s，：:]+([\s\S]+))?$/.exec(text);
  if (single) return { ids: [single[1]], question: (single[2] ?? '').slice(0, 600) };
  const comparison = /^比较共享[ \t]+([a-f0-9]{8})[ \t]+([a-f0-9]{8})(?:[\s，：:]+([\s\S]+))?$/.exec(text);
  if (!comparison || comparison[1] === comparison[2]) return null;
  return { ids: comparison.slice(1, 3), question: (comparison[3] ?? '').slice(0, 600) };
}

export function browserShareQuestion(job, owner) {
  if (!QQ.test(owner ?? '') || job.proactive || job.internalVideo || job.chat?.ref?.kind !== 'private' ||
      job.chat.ref.key !== 'private:' + owner || String(job.chat.ref.id) !== owner ||
      job.source?.qq !== owner || job.source.direction !== 'in') return null;
  return parseBrowserShareQuestion(job.source);
}

export function keepBrowserShareHistoryRow(key, owner, row) {
  return key !== 'private:' + owner || row.qq !== owner || !parseBrowserShareQuestion(row);
}

export class BrowserShare {
  constructor({ adminRoot, controls, owner, role = () => null, readAvatar = createAvatarReader(), revision, generation = () => null, report = () => {}, onLive = () => {}, onPanelTurn, onPanelDisplayed, onPanelSaveFailure = () => {}, verifyHost = publicHost, now = Date.now }) {
    Object.assign(this, { controls, owner, role, readAvatar, revision, generation, report, onLive, onPanelTurn, onPanelDisplayed, onPanelSaveFailure, verifyHost, now });
    this.pairingFile = sharePairingPath(adminRoot);
    this.rows = new Map();
    this.claims = new Set();
    this.panel = new BrowserPanelTurns(this);
    this.sockets = new Set();
    this.epoch = 0;
  }

  policy() {
    const settings = this.controls() ?? {};
    const owner = this.owner();
    return {
      enabled: settings.browserShareEnabled === true && QQ.test(owner ?? ''),
      screenshotAllowed: settings.browserShareScreenshotAllowed === true,
      owner,
    };
  }

  revoke(id) {
    const live = this.rows.get(this.liveId) ?? this.navigationLease;
    if (!id || id === this.liveId) {
      clearTimeout(this.liveExpiry);
      this.liveId = undefined;
      this.navigationLease = undefined;
      this.clearDialogue();
      this.panel.clear();
    }
    if (id) this.rows.delete(id);
    else this.rows.clear();
    this.epoch++;
    for (const claim of this.claims) if (!id || claim.ids.includes(id)) claim.controller.abort();
    if (live && (!id || live.id === id)) this.liveEvent('stop', live);
  }

  liveEvent(kind, row) {
    try { this.onLive({ kind, id: row.id, pageRevision: row.pageRevision }); } catch { /* observational hook */ }
  }

  prune() {
    const now = this.now();
    const waiting = this.navigationLease;
    if (waiting && (waiting.expiresAt <= now || waiting.owner !== this.owner() ||
        waiting.revision !== this.revision(waiting.owner))) this.revoke(waiting.id);
    for (const [id, row] of this.rows) {
      if (row.expiresAt <= now || row.owner !== this.owner() || row.revision !== this.revision(row.owner)) this.revoke(id);
    }
  }

  state() {
    const { enabled, screenshotAllowed } = this.policy();
    const count = this.rows.size + (this.navigationLease ? 1 : 0);
    const expiresAt = count ? Math.max(...[...this.rows.values(), ...(this.navigationLease ? [this.navigationLease] : [])].map(row => row.expiresAt)) : undefined;
    const live = this.rows.get(this.liveId) ?? this.navigationLease;
    return { enabled, screenshotAllowed: enabled && screenshotAllowed, active: count > 0, count,
      ...(expiresAt ? { expiresAt } : {}), ...(live ? { live: { expiresAt: live.expiresAt, revision: live.pageRevision,
        ...(this.navigationLease ? { navigating: true } : {}) } } : {}) };
  }

  publish() {
    const { enabled, count, expiresAt, live } = this.state();
    const status = !enabled ? 'disabled' : this.pipeError ? 'error' :
      !this.server?.listening ? 'unpaired' : count ? 'active' : 'ready';
    const result = { status, count, ...(expiresAt ? { expiresAt } : {}), ...(live ? { live } : {}) };
    const fingerprint = JSON.stringify(result);
    if (this.lastStatus !== fingerprint) {
      this.lastStatus = fingerprint;
      this.report(result);
    }
  }

  syncPolicy() {
    const policy = this.policy(), stamp = JSON.stringify(policy);
    if (stamp !== this.policyStamp) {
      this.policyStamp = stamp;
      this.revoke();
    }
    this.prune();
    return policy;
  }

  async handle(request, signal) {
    const policy = this.syncPolicy();
    this.publish();
    if (this.closed || signal?.aborted) return fail('SHARE_CHANGED');
    if (!isRecord(request)) return fail('BAD_REQUEST');
    if (request.op === 'panel-avatars') {
      if (!hasOnly(request,['op','id']) || typeof request.id!=='string' || !ID.test(request.id)) return fail('BAD_REQUEST');
      if (!policy.enabled) return fail('DISABLED');
      const row=this.rows.get(request.id), role=this.role();
      if (!row || this.liveId!==row.id || row.owner!==policy.owner) return fail('SHARE_CHANGED');
      const images=await Promise.all([this.readAvatar(row.owner),this.readAvatar(role)]);
      this.syncPolicy();
      const current=this.rows.get(row.id);
      // Scrolling replaces the page snapshot. Participant portraits belong to the document lease.
      if (signal?.aborted || this.closed || this.liveId!==row.id || !current ||
          current.owner!==row.owner || current.revision!==row.revision || current.url!==row.url ||
          current.expiresAt!==row.expiresAt || role!==this.role()) return fail('SHARE_CHANGED');
      const portraits={};
      for (const [i,side] of ['owner','role'].entries()){
        const image=images[i];
        if(image)portraits[side]='data:'+image.type+';base64,'+image.bytes.toString('base64');
      }
      return {ok:true,portraits};
    }
    if (['panel-submit','panel-poll','panel-ack'].includes(request.op)) return this.panel.handle(request,policy);
    if (request.op === 'status' || request.op === 'stop') {
      if (Object.keys(request).length !== 1) return fail('BAD_REQUEST');
      if (request.op === 'stop') { this.revoke(); this.publish(); }
      return { ok: true, ...this.state() };
    }
    if (request.op === 'live-stop') {
      if (!hasOnly(request, ['op', 'id']) || typeof request.id !== 'string' || !ID.test(request.id)) return fail('BAD_REQUEST');
      if (this.liveId !== request.id) return fail('SHARE_CHANGED');
      this.revoke(request.id);
      this.publish();
      return { ok: true, ...this.state() };
    }
    if (request.op === 'live-update') return this.updateLive(request, policy);
    if (request.op === 'live-suspend') return this.suspendLive(request, policy);
    if (request.op === 'live-navigate') return this.navigateLive(request, policy, signal);
    const live = request.op === 'live-start';
    if ((!live && request.op !== 'share') || !hasOnly(request, live ? ['op', 'page', 'visual', 'chat', 'chatTarget'] : ['op', 'page', 'replace'])) return fail('BAD_REQUEST');
    if (!policy.enabled) return fail('DISABLED');
    if (live && this.liveId) return fail('LIVE_ALREADY_ACTIVE');
    const { page, replace, visual, chat } = request;
    if (live && [visual, chat].some(value => value !== undefined && value !== true)) return fail('BAD_REQUEST');
    if (request.chatTarget !== undefined && (request.chatTarget !== 'browser' || chat !== true)) return fail('BAD_REQUEST');
    if (!hasOnly(page, ['url', 'title', 'text', 'image']) ||
        !validText(page.title, 180) || !validText(page.text, 2200) ||
        (!page.text.trim() && !page.image) || (replace !== undefined && (typeof replace !== 'string' || !ID.test(replace)))) return fail('BAD_PAGE');
    const url = publicPageUrl(page.url);
    if (!url) return fail('PAGE_BLOCKED');
    const image = page.image === undefined ? null : shareImage(page.image);
    if (live && page.image !== undefined && !visual) return fail('BAD_PAGE');
    if (live && visual && !policy.screenshotAllowed) return fail('SCREENSHOT_DISABLED');
    if (page.image !== undefined && !policy.screenshotAllowed) return fail('SCREENSHOT_DISABLED');
    if (page.image !== undefined && !image) return fail('BAD_IMAGE');
    const epoch = this.epoch, revision = this.revision(policy.owner);
    let allowed = false;
    try { allowed = await this.verifyHost(url.hostname); } catch { /* fail closed */ }
    this.syncPolicy();
    if (signal?.aborted || this.closed || this.epoch !== epoch || this.revision(policy.owner) !== revision) return fail('SHARE_CHANGED');
    if (!allowed) return fail('PAGE_BLOCKED');
    if (live && this.liveId) return fail('LIVE_ALREADY_ACTIVE');
    if (replace !== undefined) {
      const prior = this.rows.get(replace);
      if (!prior || prior.url !== url.href || replace === this.liveId) return fail('SHARE_CHANGED');
      this.revoke(replace);
    }
    if (this.rows.size + (this.navigationLease ? 1 : 0) >= MAX_PAGES) this.revoke([...this.rows.keys()].find(id => id !== this.liveId));
    let id;
    do { id = crypto.randomBytes(4).toString('hex'); } while (this.rows.has(id));
    const capturedAt = this.now(), expiresAt = capturedAt + LIFETIME;
    const row = { id, owner: policy.owner, revision, url: url.href, title: page.title, text: page.text, image: live ? null : image, capturedAt, expiresAt };
    if (live) {
      this.liveId = id;
      row.pageRevision = 1;
      row.visual = visual === true;
      row.chat = chat === true;
      if (request.chatTarget) row.chatTarget = request.chatTarget;
      row.frames = Object.freeze(image ? [Object.freeze({ image, at: capturedAt })] : []);
      this.liveExpiry = setTimeout(() => { this.prune(); this.publish(); }, LIFETIME);
      this.liveExpiry.unref?.();
    }
    this.rows.set(id, Object.freeze(row));
    this.publish();
    if (live) this.liveEvent('start', row);
    return { ok: true, ...this.state(), id, expiresAt, ...(live ? { revision: row.pageRevision } : {}) };
  }

  updateLive(request, policy) {
    const { id, revision, page } = request;
    if (!hasOnly(request, ['op', 'id', 'revision', 'page']) || typeof id !== 'string' || !ID.test(id) ||
        !Number.isSafeInteger(revision) || revision < 1) return fail('BAD_REQUEST');
    if (!policy.enabled) return fail('DISABLED');
    if (!hasOnly(page, ['url', 'title', 'text', 'image']) || !validText(page.title, 180) ||
        !validText(page.text, 2200)) return fail('BAD_PAGE');
    const url = publicPageUrl(page.url);
    if (!url) return fail('PAGE_BLOCKED');
    const previous = this.rows.get(id);
    if (id !== this.liveId || previous?.pageRevision !== revision || previous.url !== url.href) return fail('SHARE_CHANGED');
    if (page.image !== undefined && (!previous.visual || !policy.screenshotAllowed)) return fail('SCREENSHOT_DISABLED');
    const frame = page.image == null ? null : shareImage(page.image);
    if (page.image != null && !frame) return fail('BAD_IMAGE');
    const freshFrame = frame && frame.data !== previous.frames.at(-1)?.image.data;
    const clearFrames = page.image === null && previous.frames.length > 0;
    const changed = previous.title !== page.title || previous.text !== page.text || freshFrame || clearFrames;
    const capturedAt = this.now();
    const frames = clearFrames ? Object.freeze([]) : freshFrame ?
      Object.freeze([...previous.frames, Object.freeze({ image: frame, at: capturedAt })].slice(-3)) : frame ?
        Object.freeze([...previous.frames.slice(0, -1), Object.freeze({ image: frame, at: capturedAt })]) : previous.frames;
    const row = changed || frame ? Object.freeze({ ...previous, title: page.title, text: page.text,
      capturedAt, frames, pageRevision: changed ? revision + 1 : revision }) : previous;
    if (changed || frame) {
      this.rows.set(id, row);
      this.publish();
      if (changed) this.liveEvent('update', row);
    }
    return { ok: true, ...this.state(), id, expiresAt: row.expiresAt, revision: row.pageRevision };
  }

  suspendLive(request, policy) {
    if (!hasOnly(request, ['op', 'id']) || typeof request.id !== 'string' || !ID.test(request.id)) return fail('BAD_REQUEST');
    if (!policy.enabled) return fail('DISABLED');
    if (request.id !== this.liveId) return fail('SHARE_CHANGED');
    const prior = this.rows.get(request.id);
    if (!prior && !this.navigationLease) return fail('SHARE_CHANGED');
    if (prior) {
      const { id, owner, revision, visual, chat, chatTarget, expiresAt, pageRevision } = prior;
      this.navigationLease = Object.freeze({ id, owner, revision, visual, chat, expiresAt, pageRevision,
        ...(chatTarget ? {chatTarget} : {}),
        origin: new URL(prior.url).origin });
      this.rows.delete(id);
      this.clearDialogue();
      this.panel.clear();
      this.epoch++;
      for (const claim of this.claims) if (claim.ids.includes(id)) claim.controller.abort();
      this.liveEvent('stop', prior);
      this.publish();
    }
    return { ok: true, ...this.state(), id: request.id, expiresAt: this.navigationLease.expiresAt,
      revision: this.navigationLease.pageRevision };
  }

  async navigateLive(request, policy, signal) {
    if (!hasOnly(request, ['op', 'id', 'page']) || typeof request.id !== 'string' || !ID.test(request.id)) return fail('BAD_REQUEST');
    if (!policy.enabled) return fail('DISABLED');
    const pending = this.navigationLease;
    if (!pending || request.id !== pending.id || request.id !== this.liveId) return fail('SHARE_CHANGED');
    const { page } = request;
    if (!hasOnly(page, ['url', 'title', 'text', 'image']) || !validText(page.title, 180) ||
        !validText(page.text, 2200) || (!page.text.trim() && !page.image)) return fail('BAD_PAGE');
    const url = publicPageUrl(page.url);
    if (!url || url.origin !== pending.origin) return fail('PAGE_BLOCKED');
    if (page.image !== undefined && (!pending.visual || !policy.screenshotAllowed)) return fail('SCREENSHOT_DISABLED');
    const image = page.image === undefined ? null : shareImage(page.image);
    if (page.image !== undefined && !image) return fail('BAD_IMAGE');
    const epoch = this.epoch;
    let allowed = false;
    try { allowed = await this.verifyHost(url.hostname); } catch { /* retain original public-host boundary */ }
    this.syncPolicy();
    if (signal?.aborted || this.closed || this.epoch !== epoch || this.navigationLease !== pending ||
        pending.expiresAt <= this.now()) return fail('SHARE_CHANGED');
    if (!allowed) return fail('PAGE_BLOCKED');
    let id;
    do { id = crypto.randomBytes(4).toString('hex'); } while (id === pending.id || this.rows.has(id));
    const capturedAt = this.now();
    const row = Object.freeze({ id, owner: pending.owner, revision: pending.revision,
      url: url.href, title: page.title, text: page.text, image: null, capturedAt, expiresAt: pending.expiresAt,
      pageRevision: 1, visual: pending.visual, chat: pending.chat, ...(pending.chatTarget ? {chatTarget:pending.chatTarget} : {}),
      frames: Object.freeze(image ? [Object.freeze({ image, at: capturedAt })] : []) });
    this.navigationLease = undefined;
    this.liveId = id;
    this.rows.set(id, row);
    this.publish();
    this.liveEvent('continue', row);
    return { ok: true, ...this.state(), id, expiresAt: row.expiresAt, revision: 1 };
  }

  claim(key, source, ids) {
    const policy = this.syncPolicy();
    this.publish();
    if (!policy.enabled || key !== 'private:' + policy.owner || source?.qq !== policy.owner ||
        source.direction !== 'in' || isForwarded(source) || !ids.length || ids.length > 2 ||
        new Set(ids).size !== ids.length || !ids.every(id => this.rows.has(id))) return null;
    return this.claimRows(ids);
  }

  claimLiveProactive(key, id) {
    const policy = this.syncPolicy();
    this.publish();
    const row = this.rows.get(id);
    return policy.enabled && key === 'private:' + policy.owner && id === this.liveId &&
      row?.chat === true ? this.claimRows([id]) : null;
  }

  claimRows(ids) {
    const claim = { ids, rows: ids.map(id => this.rows.get(id)), controller: new AbortController() };
    this.claims.add(claim);
    return claim;
  }

  clearDialogue() { this.liveDialogue = undefined; }

  recentDialogue(claim, generation) {
    const page = claim?.rows.length === 1 ? claim.rows[0] : null;
    if (!page?.pageRevision || page.id !== this.liveId || !this.current(claim)) return [];
    const dialogue = this.liveDialogue;
    if (!dialogue) return [];
    if (dialogue.id !== page.id || dialogue.generation !== generation) {
      this.clearDialogue();
      return [];
    }
    return dialogue.entries.slice();
  }

  recordDialogue(claim, generation, { sourceIds = [], question, answer }) {
    const page = claim?.rows.length === 1 ? claim.rows[0] : null;
    if (!page?.pageRevision || page.id !== this.liveId || !this.current(claim) || !answer) return;
    const dialogue = this.liveDialogue;
    const previous = dialogue?.id === page.id && dialogue.generation === generation ? dialogue.entries : [];
    const entries = [...previous.slice(1 - LIVE_DIALOGUE_TURNS), Object.freeze({
      sourceIds: Object.freeze(sourceIds.slice(-16)),
      ...(question ? { question: String(question).slice(0, 350) } : {}),
      answer: String(answer).slice(0, 500),
      pageRevision: page.pageRevision,
      confirmedAt: this.now(),
    })];
    while (entries.length && JSON.stringify(entries).length > LIVE_DIALOGUE_CHARS) entries.shift();
    this.liveDialogue = { id: page.id, generation, entries };
  }

  current(claim) {
    this.syncPolicy();
    this.publish();
    return !this.closed && !claim.controller.signal.aborted && this.claims.has(claim)
      && claim.rows.every(row => this.rows.get(row.id) === row || Boolean(row.pageRevision && this.liveId === row.id));
  }

  reconfigure() {
    if (this.closed) return;
    this.syncPolicy();
    const token = process.platform === 'win32' ? readPairing(this.pairingFile) : null;
    if (token !== this.token) {
      this.disconnect();
      this.token = token;
    }
    if (token && !this.server) this.listen('\\\\.\\pipe\\dsh-social-browser-share-' + token.slice(0, 32), token);
    this.publish();
  }

  listen(address, token) {
    const server = net.createServer(socket => this.connection(socket, token));
    this.server = server;
    server.maxConnections = 8;
    server.on('error', () => {
      if (this.server !== server) return;
      this.disconnect();
      this.pipeError = true;
      this.publish();
    });
    server.once('listening', () => {
      if (this.server !== server) return;
      this.pipeError = false;
      this.publish();
    });
    server.listen(address);
    server.unref();
  }

  connection(socket, token) {
    this.sockets.add(socket);
    const controller = new AbortController();
    let bytes = Buffer.alloc(0), received = false;
    socket.setTimeout(3500, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      controller.abort();
      this.sockets.delete(socket);
    });
    socket.on('data', chunk => {
      if (received || bytes.length + chunk.length > MAX_PACKET) { socket.destroy(); return; }
      bytes = Buffer.concat([bytes, chunk]);
      const end = bytes.indexOf(10);
      if (end === -1) return;
      received = true;
      if (end !== bytes.length - 1) { socket.destroy(); return; }
      let value;
      try { value = JSON.parse(bytes.subarray(0, end).toString('utf8')); } catch { socket.destroy(); return; }
      bytes = Buffer.alloc(0);
      if (!isRecord(value) || typeof value.token !== 'string' || !TOKEN.test(value.token) ||
          !crypto.timingSafeEqual(Buffer.from(value.token), Buffer.from(token))) {
        socket.end(JSON.stringify(fail('UNPAIRED')) + '\n');
        return;
      }
      delete value.token;
      void this.handle(value, controller.signal).then(
        result => { if (!socket.destroyed) socket.end(JSON.stringify(result) + '\n'); },
        () => { if (!socket.destroyed) socket.end(JSON.stringify(fail('BRIDGE_ERROR')) + '\n'); },
      );
    });
  }

  disconnect() {
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
    this.server = null;
    this.pipeError = false;
    this.revoke();
  }

  close() {
    this.closed = true;
    this.disconnect();
  }
}
