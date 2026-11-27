import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const HOST_NAME = 'com.dsh_social.browser_share';
export const EXTENSION_ORIGIN = 'chrome-extension://hfibhgkjffinijkhejdpjbbpgfgdlkjd/';
export const MAX_NATIVE_BYTES = 512 * 1024;
const MAX_PIPE_BYTES = MAX_NATIVE_BYTES + 128;
const MAX_RESPONSE_BYTES = 4096;
const TIMEOUT_MS = 2500;
const decoder = new TextDecoder('utf-8', { fatal: true });
const idPattern = /^[a-f0-9]{8}$/;
const turnPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const isTurnId = value => typeof value === 'string' && turnPattern.test(value);
const panelOps = new Set(['panel-submit','panel-poll','panel-ack']);
const tokenPattern = /^[a-f0-9]{64}$/;
const runtimeCodes = new Set([
  'BAD_IMAGE', 'BAD_PAGE', 'BAD_REQUEST', 'BRIDGE_ERROR', 'DISABLED',
  'PAGE_BLOCKED', 'SCREENSHOT_DISABLED', 'SHARE_CHANGED', 'UNPAIRED', 'LIVE_ALREADY_ACTIVE', 'PANEL_BUSY', 'PANEL_LIMIT',
]);

function failure(code) {
  return Object.assign(new Error(code), { bridgeCode: code });
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function onlyKeys(value, keys) {
  return record(value) && Object.keys(value).every(key => keys.includes(key));
}

export function encodeNativeMessage(message) {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}

export async function readNativeMessage(input, timeoutMs = TIMEOUT_MS) {
  const header = Buffer.alloc(4);
  let headerOffset = 0;
  let payload;
  let payloadOffset = 0;
  const timer = setTimeout(() => input.destroy(failure('native-timeout')), timeoutMs);
  try {
    for await (const chunk of input) {
      let pos = 0;
      if (!payload) {
        pos = chunk.copy(header, headerOffset, 0, 4 - headerOffset);
        headerOffset += pos;
        if (headerOffset < 4) continue;
        const length = header.readUInt32LE();
        if (length < 2 || length > MAX_NATIVE_BYTES) throw failure('native-size');
        payload = Buffer.alloc(length);
      }
      const copied = chunk.copy(payload, payloadOffset, pos, pos + payload.length - payloadOffset);
      payloadOffset += copied;
      if (payloadOffset === payload.length) {
        if (chunk.length !== pos + copied) throw failure('native-trailing-data');
        try { return JSON.parse(decoder.decode(payload)); }
        catch { throw failure('native-json'); }
      }
    }
    throw failure('native-incomplete');
  } finally {
    clearTimeout(timer);
  }
}

export function pipeForToken(token) {
  if (typeof token !== 'string' || !tokenPattern.test(token)) throw failure('not-paired');
  return '\\\\.\\pipe\\dsh-social-browser-share-' + token.slice(0, 32);
}

function readToken(directory) {
  try {
    const filename = path.join(directory, 'pairing.json');
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.size > 256) throw failure('not-paired');
    const pair = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (!onlyKeys(pair, ['token'])) throw failure('not-paired');
    pipeForToken(pair.token);
    return pair.token;
  } catch {
    throw failure('not-paired');
  }
}

// Only the deliberately installed display files can accompany a confirmed
// live receipt. Paths, animation projects and image metadata stay on this PC.
function readOverlayPortrait(directory, filename, bundled = false) {
  const file = path.join(directory, bundled ? 'bundled-' + filename : filename);
  const expressions = filename === 'expression-poses.png';
  const glints = filename === 'wry-glints.png';
  const clip = filename === 'idle-play.png' || filename === 'idle-play-alt.png';
  let fd;
  try {
    if (path.relative(file, fs.realpathSync.native(file))) return;
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.nlink !== 1 || before.size > (glints ? 8 : clip ? 256 : 128) * 1024 || before.size < 45) return;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (before.ino !== stat.ino || before.dev !== stat.dev || stat.nlink !== 1 || stat.size !== before.size) return;
    const data = Buffer.alloc(stat.size);
    if (fs.readSync(fd, data, 0, data.length, 0) !== data.length ||
        !data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return;
    const allowed = new Set(['IHDR','PLTE','tRNS','IDAT','IEND','acTL','fcTL','fdAT']);
    let pixels = false, declared=0, frames=0, seconds=0;
    for (let at = 8; at + 12 <= data.length;) {
      const size = data.readUInt32BE(at), chunk = data.toString('latin1', at+4, at+8);
      if (at+size+12 > data.length || !allowed.has(chunk)) return;
      if (at === 8) {
        if (chunk !== 'IHDR' || size !== 13) return;
        if ((glints || clip) && (data[at+16]!==8 || data[at+17]!==6)) return;
        for (const offset of [8,12]) {
          const dimension = data.readUInt32BE(at+offset);
          const exact = expressions ? [286,382] : glints || clip ? [143,191] : null;
          if (exact ? dimension!==exact[offset===8?0:1] : dimension<1 || dimension>256) return;
        }
      } else if (chunk === 'IHDR') return;
      if ((expressions || glints) && ['acTL','fcTL','fdAT'].includes(chunk)) return;
      if (chunk === 'acTL') {
        if (size!==8 || declared || pixels) return;
        declared=data.readUInt32BE(at+8);
        if (declared>(clip?48:32) || clip && (declared<2 || data.readUInt32BE(at+12)!==1)) return;
      }
      if (clip && (chunk==='PLTE' || chunk==='tRNS')) return;
      if (clip && chunk==='fcTL') {
        if (!declared || size!==26 || ++frames>declared) return;
        const width=data.readUInt32BE(at+12),height=data.readUInt32BE(at+16);
        if (!width || !height || width+data.readUInt32BE(at+20)>143 || height+data.readUInt32BE(at+24)>191) return;
        const delay=data.readUInt16BE(at+28)/(data.readUInt16BE(at+30)||100);
        if (delay<.01) return;
        seconds+=delay;
      }
      if (chunk === 'IDAT') pixels = true;
      at += size + 12;
      if (chunk === 'IEND') return size === 0 && at === data.length && pixels &&
        (!clip || frames===declared && seconds>=3 && seconds<=7.001) ? data.toString('base64') : undefined;
    }
  } catch { /* A missing or unsuitable private skin uses the built-in bookmark. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function validateRequest(value) {
  if (!record(value)) throw failure('invalid-request');
  if (value.op === 'status' || value.op === 'stop') {
    if (Object.keys(value).length !== 1) throw failure('invalid-request');
    return value;
  }
  const isId = id => typeof id === 'string' && idPattern.test(id);
  if(value.op==='panel-avatars'){
    if(!onlyKeys(value,['op','id'])||!isId(value.id))throw failure('invalid-request');
    return value;
  }
  const isImage = image => onlyKeys(image, ['mime', 'data']) &&
    image.mime === 'image/jpeg' && typeof image.data === 'string';
  if (panelOps.has(value.op)) {
    const submit = value.op === 'panel-submit';
    if (!onlyKeys(value,submit?['op','id','requestId','text']:['op','id','requestId']) || !isId(value.id) ||
        !(value.op === 'panel-poll' && value.requestId === undefined) && !isTurnId(value.requestId) ||
        submit && (typeof value.text !== 'string' || !value.text.trim() || value.text.length > 600)) throw failure('invalid-request');
    return value;
  }
  if (value.op === 'live-stop' || value.op === 'live-suspend') {
    if (!onlyKeys(value, ['op', 'id']) || !isId(value.id)) throw failure('invalid-request');
    return value;
  }
  if (value.op === 'live-navigate') {
    if (!onlyKeys(value, ['op', 'id', 'page']) || !isId(value.id) ||
        !onlyKeys(value.page, ['url', 'title', 'text', 'image']) ||
        [value.page.url, value.page.title, value.page.text].some(field => typeof field !== 'string') ||
        value.page.image !== undefined && !isImage(value.page.image)) throw failure('invalid-request');
    return value;
  }
  if (value.op === 'live-start' || value.op === 'live-update') {
    const update = value.op === 'live-update';
    if (!onlyKeys(value, update ? ['op', 'id', 'revision', 'page'] : ['op', 'page', 'visual', 'chat', 'chatTarget']) ||
        !onlyKeys(value.page, ['url', 'title', 'text', 'image']) ||
        [value.page.url, value.page.title, value.page.text].some(field => typeof field !== 'string') ||
        update && (!isId(value.id) || !Number.isSafeInteger(value.revision) || value.revision < 1) ||
        !update && [value.visual, value.chat].some(flag => flag !== undefined && flag !== true) ||
        value.chatTarget !== undefined && (value.chatTarget !== 'browser' || value.chat !== true)) {
      throw failure('invalid-request');
    }
    const image = value.page.image;
    if (image !== undefined && (!update && value.visual !== true ||
        !(update && image === null) && !isImage(image))) {
      throw failure('invalid-request');
    }
    return value;
  }
  if (value.op !== 'share' || !onlyKeys(value, ['op', 'page', 'replace']) ||
      !onlyKeys(value.page, ['url', 'title', 'text', 'image'])) {
    throw failure('invalid-request');
  }
  if (value.replace !== undefined && !isId(value.replace)) {
    throw failure('invalid-request');
  }
  const { url, title, text, image } = value.page;
  if ([url, title, text].some(field => typeof field !== 'string')) throw failure('invalid-request');
  if (image !== undefined && !isImage(image)) throw failure('invalid-request');
  return value;
}

// Only an explicit panel operation may receive private dialogue.
function publicResponse(value, request) {
  if (!record(value) || typeof value.ok !== 'boolean') throw failure('runtime-response');
  if (!value.ok) {
    if (!runtimeCodes.has(value.code)) throw failure('runtime-response');
    return { ok: false, code: value.code };
  }
  if(request.op==='panel-avatars'){
    if(!onlyKeys(value.portraits,['owner','role']))throw failure('runtime-response');
    const portraits={};
    for(const [side,src] of Object.entries(value.portraits)){
      if(typeof src!=='string'||src.length>43720||!/^data:image\/(?:jpeg;base64,\/9j\/|png;base64,iVBORw0KGgo)[A-Za-z0-9+/]+=*$/.test(src))throw failure('runtime-response');
      portraits[side]=src;
    }
    return {ok:true,portraits};
  }
  if (panelOps.has(request.op)) {
    const turn = value.turn;
    if (turn === null && request.op === 'panel-poll') return {ok:true,turn:null};
    if (!record(turn) || !isTurnId(turn.requestId) ||
        request.requestId !== undefined && request.requestId !== turn.requestId ||
        !['pending','ready','displayed','failed'].includes(turn.state)) throw failure('runtime-response');
    const wire = { requestId:turn.requestId, state:turn.state };
    if (turn.question !== undefined) {
      if (typeof turn.question !== 'string' || turn.question.length > 600) throw failure('runtime-response');
      wire.question = turn.question;
    }
    if (turn.state === 'ready' || turn.state === 'displayed') {
      if (typeof turn.text !== 'string' || !turn.text.trim() || turn.text.length > 4000) throw failure('runtime-response');
      wire.text = turn.text;
    }
    if (turn.proactive === true) wire.proactive = true;
    return {ok:true,turn:wire};
  }
  const result = { ok: true };
  for (const key of ['enabled', 'screenshotAllowed', 'active']) {
    if (typeof value[key] === 'boolean') result[key] = value[key];
  }
  if (Number.isSafeInteger(value.count) && value.count >= 0 && value.count <= 20) result.count = value.count;
  if (Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0) result.expiresAt = value.expiresAt;
  if (typeof value.id === 'string' && idPattern.test(value.id)) result.id = value.id;
  if (result.id && Number.isSafeInteger(value.revision) && value.revision > 0) result.revision = value.revision;
  const live = value.live;
  if (record(live) && Number.isSafeInteger(live.expiresAt) && live.expiresAt > 0 &&
      Number.isSafeInteger(live.revision) && live.revision > 0) {
    result.live = { expiresAt: live.expiresAt, revision: live.revision, ...(live.navigating === true ? { navigating: true } : {}) };
  }
  return result;
}

export function requestRuntime(token, request, { timeoutMs = TIMEOUT_MS } = {}) {
  const pipe = pipeForToken(token);
  const packet = JSON.stringify({ ...request, token }) + '\n';
  if (Buffer.byteLength(packet) > MAX_PIPE_BYTES) throw failure('native-size');
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipe);
    let chunks = [];
    let length = 0;
    let done = false;
    const timer = setTimeout(() => finish(failure('runtime-timeout')), timeoutMs);
    function finish(error, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      chunks = [];
      if (error) reject(error);
      else resolve(value);
    }
    socket.once('connect', () => socket.write(packet, 'utf8'));
    socket.once('error', () => finish(failure('runtime-unavailable')));
    socket.once('end', () => finish(failure('runtime-incomplete')));
    socket.on('data', chunk => {
      length += chunk.length;
      const limit=request.op==='panel-avatars'?88*1024:panelOps.has(request.op)?32*1024:MAX_RESPONSE_BYTES;
      if (length > limit) return finish(failure('runtime-size'));
      chunks.push(chunk);
      const newline = chunk.indexOf(0x0a);
      if (newline === -1) return;
      if (newline !== chunk.length - 1) return finish(failure('runtime-response'));
      let value;
      try { value = publicResponse(JSON.parse(decoder.decode(Buffer.concat(chunks, length))),request); }
      catch { return finish(failure('runtime-response')); }
      finish(null, value);
    });
  });
}

export async function serveNativeMessage({
  origin,
  input = process.stdin,
  directory = path.dirname(fileURLToPath(import.meta.url)),
} = {}) {
  try {
    if (origin !== EXTENSION_ORIGIN && origin !== EXTENSION_ORIGIN.slice(0, -1)) {
      throw failure('origin-denied');
    }
    const message = await readNativeMessage(input);
    const wantsPortrait = ['live-start','live-navigate','live-update'].includes(message?.op) && message.overlay === true;
    if (wantsPortrait) delete message.overlay;
    const request = validateRequest(message);
    const response = await requestRuntime(readToken(directory), request);
    if (wantsPortrait && response.ok && response.id && (request.op!=='live-update' || response.id===request.id &&
        (response.revision===request.revision || response.revision===request.revision+1)) && response.revision === response.live?.revision &&
        response.expiresAt === response.live?.expiresAt && response.expiresAt > Date.now() && !response.live.navigating) {
      let bundled=false;
      try { bundled=!fs.lstatSync(path.join(directory,'overlay-portrait.png'),{throwIfNoEntry:false}); }
      catch { /* Preserve the private choice if a custom file cannot be probed. */ }
      const readArt=name=>readOverlayPortrait(directory,name,bundled);
      const portrait = readArt('overlay-portrait.png');
      if (portrait) {
        response.overlayPortrait = portrait;
        const idlePlay=readArt('idle-play.png');
        if (idlePlay) response.overlayIdlePlay=idlePlay;
        const wave = readArt('overlay-wave.png');
        if (wave) response.overlayWave = wave;
        const expressions = readArt('expression-poses.png');
        if (expressions) {
          response.overlayExpressions = expressions;
          const glints=readArt('wry-glints.png');
          if (glints) response.overlayWryGlints=glints;
        }
        if (idlePlay) {
          const alternate=readArt('idle-play-alt.png');
          // Browser native-messaging responses have a shared 1 MiB ceiling.
          if (alternate && Buffer.byteLength(JSON.stringify({...response,overlayIdlePlayAlt:alternate}))<1024*1024)
            response.overlayIdlePlayAlt=alternate;
        }
      }
    }
    return response;
  } catch (error) {
    return { ok: false, code: error.bridgeCode ?? 'bridge-unavailable' };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const response = await serveNativeMessage({ origin: process.argv[2] });
  process.stdout.write(encodeNativeMessage(response));
}
