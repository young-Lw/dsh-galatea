// Bind a user's collection action to actual OneBot segments. Neither message
// IDs nor media addresses supplied by a model create a source capability.
import { allowAccess, chatRefOf } from './onebot-chat.mjs';
import { segmentsOf } from './onebot-text.mjs';
import { bilibiliReference, videoCard } from './inbound-content.mjs';
import { allowedImageUrl, fetchImage, imageType } from './memes.mjs';
import { validPublicUrl } from './web.mjs';
import { classifyMusicSegment, readMusicExcerpt } from './music-recognition-media.mjs';

const requests = new WeakMap();
const candidates = new WeakMap();
const ID = /^-?\d{1,24}$/;
const messageIdOf = value => typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : '';
const QQ = /^[1-9]\d{4,14}$/;
const TTL = 10 * 60_000;
const MAX_IMAGE = 8 * 1024 * 1024;
const LIMIT = 8;
const clean = (s, n) => typeof s === 'string' ? s.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, n) : '';

// The existing video watcher's start/resume rules are independent of the user's
// saved position. Retain the part and playhead supplied by the QQ message.
function videoPosition(value) {
  if (typeof value !== 'string' || /[\x00-\x20\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)) return null;
  const known = bilibiliReference(value);
  if (!known) return null;
  if (!known.bvid || !/^https?:/i.test(value)) return { url: known.url };
  const original = new URL(value);
  const part = original.searchParams.get('p');
  const times = [...original.searchParams.getAll('t'), ...new URLSearchParams(original.hash.slice(1)).getAll('t')];
  const t = times[0] ?? null;
  if (original.searchParams.getAll('p').length > 1 || times.length > 1 ||
      (part !== null && !/^[1-9]\d{0,2}$/.test(part)) || (t !== null && !/^\d{1,8}(?:\.\d{1,6})?$/.test(t))) return null;
  const result = new URL(known.url);
  if (t !== null && Number(t) > 0) result.searchParams.set('t', String(Number(t)));
  return { url: result.href };
}

function urlsIn(value) {
  const found = new Set();
  if (typeof value !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)) return [];
  const text = clean(value, 12000);
  // Bilibili's path, part and time grammar is ASCII. Chinese immediately after
  // a playhead is outside that grammar. Preserve Unicode paths on other sites.
  for (const token of text.matchAll(/https?:\/\/[^\s<>"'（）【】《》「」]+|(?<![A-Za-z0-9_/.&=?%#@-])BV[1-9A-HJ-NP-Za-km-z]{10}(?![A-Za-z0-9_/.&=%#@-])/giu)) {
    const literal = token[0].replace(/[，。！？、；：,.;!）)\]]+$/u, '');
    const bili = /^https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\//iu.test(literal);
    const prefix = bili ? literal.match(/^[\x21-\x7e]+(?=[\p{Script=Han}，。！？、；：])/u)?.[0] : null;
    const video = videoPosition(literal) ?? (prefix && videoPosition(prefix));
    if (video) found.add(video.url);
    else if (!bili && validPublicUrl(literal)) found.add(new URL(literal).href);
    if (found.size >= LIMIT) break;
  }
  return [...found];
}

function materialSegments(raw, scope, sourceQQ, fromQuote) {
  const segments = segmentsOf(raw.message).slice(0, 128);
  const messageId = messageIdOf(raw.message_id);
  const sourceAt = Number(raw.time) * 1000;
  const contextualText = fromQuote ? clean(segments.filter(s => s.type === 'text')
    .map(s => clean(s.data?.text, 400)).join(' ').replace(/https?:\/\/\S+/giu, ''), 400) : '';
  const rows = [];
  const add = (segment, value, image) => {
    if (rows.length === LIMIT || (value.url && rows.some(row => row.source.url === value.url))) return;
    const source = { scope, messageId, sourceQQ, segment, origin:fromQuote ? 'reply' : 'current', ...value,
      ...(contextualText ? { description:contextualText } : {}),
      ...(Number.isSafeInteger(sourceAt) && sourceAt > 0 && sourceAt <= Date.now() + 60_000
        ? { sourceAt, receivedAt:sourceAt } : {}) };
    rows.push({ source:Object.freeze(source), image });
  };
  for (const [segment, s] of segments.entries()) {
    if (rows.length >= LIMIT) break;
    if (s.type === 'text') {
      for (const url of urlsIn(s.data?.text)) add(segment, { kind:'link', url });
    } else if (s.type === 'json' || s.type === 'xml') {
      const card = videoCard(s, videoPosition);
      if (card) add(segment, { kind:'link', url:card.url, title:card.title });
    } else if (s.type === 'image') {
      const data = s.data ?? {};
      const file = typeof data.file === 'string' && /^[A-Za-z0-9_.{}()-]{1,200}$/.test(data.file) && !/^\.+$/.test(data.file) ? data.file : '';
      const url = typeof data.url === 'string' && data.url.length <= 4096 && allowedImageUrl(data.url) ? data.url : '';
      add(segment, { kind:'image' }, { file, url });
    }
  }
  return rows;
}

function eligible(bridge, ref, owner, account) {
  return !bridge.stopped && bridge.opts.config.enabled && QQ.test(account) && QQ.test(owner) &&
    String(bridge.opts.conn.selfId) === account && allowAccess(bridge.opts.config, ref, owner);
}

function countFrameImages(segments) {
  if (segments.length > 128) return Infinity;
  return segments.filter(s => s.type === 'image').length;
}

// Keep only small OneBot references in the same short-lived capability as U1.
// In particular, an inline file, full audio, or a local path never enters a tool result.
function musicMaterials(raw, scope, sourceQQ, origin) {
  const parts = segmentsOf(raw.message);
  if (parts.length > 128) return { count:Infinity, rows:[] };
  const rows = [];
  for (const [segment, part] of parts.entries()) {
    const kind = classifyMusicSegment(part);
    if (!kind) continue;
    if (rows.length === LIMIT) return { count:Infinity, rows:[] };
    const data = {};
    for (const field of ['file','file_id','name','file_name','url','size','file_size','busid']) {
      const value = part.data?.[field];
      if (Number.isSafeInteger(value) || typeof value === 'string' && value.length <= (field === 'url' ? 4096 : 255))
        data[field] = value;
    }
    const at = Number(raw.time) * 1000;
    const source = Object.freeze({scope,sourceQQ,messageId:messageIdOf(raw.message_id),origin,kind,segment,
      ...(Number.isSafeInteger(at) && at > 0 && at <= Date.now() + 60000 ? {receivedAt:at,sourceAt:at} : {})});
    rows.push({source, raw:{type:part.type,data}});
  }
  return { count:rows.length, rows };
}

export function rememberCollectionRequest(bridge, ref, raw, event) {
  const account = String(bridge.opts.conn.selfId ?? '');
  const owner = String(raw.user_id ?? '');
  const messageId = messageIdOf(raw.message_id);
  if (!ref || chatRefOf(raw)?.key !== ref.key || !eligible(bridge, ref, owner, account) || !event?.id || !ID.test(messageId) ||
      (raw.self_id !== undefined && String(raw.self_id) !== account) ||
      (raw.sender?.user_id != null && String(raw.sender.user_id) !== owner) ||
      event.qq !== owner || event.messageId !== messageId) return;
  const parts = segmentsOf(raw.message);
  const replies = parts.filter(s => s.type === 'reply');
  if (replies.length > 1) return;
  const replyId = replies.length ? messageIdOf(replies[0].data?.id) : '';
  if (replies.length && !ID.test(replyId)) return;
  const rows = materialSegments(raw, ref.key, owner, false);
  const captureMusic = (!bridge.social || bridge.social.cfg?.controls?.musicRecognitionEnabled === true) &&
    !parts.some(s => s.type === 'at' && String(s.data?.qq) !== account) &&
    (ref.kind !== 'private' || (raw.group_id == null && (raw.target_id == null || String(raw.target_id) === account)));
  const directMusic = captureMusic ? musicMaterials(raw, ref.key, owner, 'current') : null;
  const frameWords = parts.length <= 128 ? parts.filter(s => s.type === 'text').map(s => String(s.data?.text ?? '')).join('') : '';
  const frameConsent = parts.every(s => s.type === 'text' || s.type === 'reply' || (s.type === 'at' && String(s.data?.qq) === account)) &&
    /^(?:可以(?:查|提交)?|同意(?:提交|查询)?|确认(?:提交)?|查吧|好的?|好呀|行|嗯)[！!。\s]*$/u.test(frameWords.trim());
  if (!replyId && !rows.length && !directMusic?.count && !frameConsent) return;
  let entries = requests.get(bridge);
  if (!entries) { entries = new Map(); requests.set(bridge, entries); }
  const now = Date.now();
  for (const [id, entry] of entries) {
    if (entry.expires > now && entries.size < 128) break;
    entries.delete(id);
  }
  entries.set(event.id, { eventId:event.id, messageId, ref, owner, account, replyId, rows, expires:now + TTL,
    frameWords:frameWords.length <= 160 ? frameWords : '', frameConsent, frameDirect:countFrameImages(parts), frameQuoted:0,
    directMusic });
}

function current(bridge, actor, entry) {
  return entry && requests.get(bridge)?.get(entry.eventId) === entry && entry.expires > Date.now() &&
    actor.scope === entry.ref.key && actor.owner === entry.owner && actor.account === entry.account &&
    eligible(bridge, entry.ref, entry.owner, entry.account);
}

function authorOfQuote(raw, entry) {
  if (!raw || messageIdOf(raw.message_id) !== entry.replyId || raw.message_type !== entry.ref.kind ||
      (raw.self_id !== undefined && String(raw.self_id) !== entry.account)) return '';
  const author = String(raw.sender?.user_id ?? raw.user_id ?? '');
  if (!QQ.test(author) || (raw.sender?.user_id != null && raw.user_id != null && String(raw.user_id) !== author)) return '';
  if (entry.ref.kind === 'group') return String(raw.group_id) === entry.ref.id ? author : '';
  if (raw.group_id != null) return '';
  const target = raw.target_id == null ? '' : String(raw.target_id);
  if (author === entry.owner && (!target || target === entry.account)) return author;
  return author === entry.account && target === entry.owner ? author : '';
}

export async function collectionCandidates(bridge, actor, event) {
  const entry = requests.get(bridge)?.get(event?.id);
  if (!current(bridge, actor, entry) || String(event.messageId) !== entry.messageId || event.qq !== entry.owner) return [];
  if (entry.replyId && !entry.quoteRead) {
    const directRows = entry.rows;
    entry.rows = [];
    entry.quoteRead = (async () => {
      try {
        const raw = await bridge.opts.conn.call('get_msg', { message_id:entry.replyId }, 5000);
        const author = authorOfQuote(raw, entry);
        if (!author || !current(bridge, actor, entry)) return;
        if (entry.directMusic) entry.quotedMusic = musicMaterials(raw, entry.ref.key, author, 'reply');
        entry.frameQuoted = countFrameImages(segmentsOf(raw.message));
        const quoted = materialSegments(raw, entry.ref.key, author, true);
        const quoteLinks = new Set(quoted.map(row => row.source.url).filter(Boolean));
        entry.rows = [...quoted, ...directRows.filter(row => !quoteLinks.has(row.source.url))].slice(0, LIMIT);
      } catch { /* A failed quote lookup grants no materials. */ }
    })();
  }
  await entry.quoteRead;
  if (!current(bridge, actor, entry)) return [];
  return entry.rows.map(row => {
    candidates.set(row.source, { entry, image:row.image });
    return row.source;
  });
}

// A model-supplied quote or text embedded inside a forwarded card is never the
// uploader's instruction. Read only literal text segments of the current event.
export function frameRequestWords(bridge, actor, event) {
  const entry = requests.get(bridge)?.get(event?.id);
  if (!current(bridge, actor, entry) || entry.messageId !== String(event.messageId) || entry.owner !== event.qq) return '';
  return entry.frameWords;
}

export function frameConsentMatches(bridge,actor,event,offerMessageId) {
  const entry = requests.get(bridge)?.get(event?.id);
  return Boolean(current(bridge,actor,entry) && entry.frameConsent && entry.messageId === String(event.messageId) &&
    (!entry.replyId || entry.replyId === offerMessageId));
}

export async function frameRequestImages(bridge, actor, event) {
  const rows = (await collectionCandidates(bridge, actor, event)).filter(s => s.kind === 'image');
  const entry = requests.get(bridge)?.get(event?.id);
  if (!current(bridge, actor, entry)) return { status:'source_unavailable' };
  if (entry.frameDirect && entry.frameQuoted || rows.length !== entry.frameDirect + entry.frameQuoted)
    return { status:'choose_one_image' };
  return rows.length ? { status:'available', rows } : { status:'source_unavailable' };
}

export function frameSourceCurrent(bridge, actor, source) {
  return Boolean(current(bridge, actor, candidates.get(source)?.entry));
}

export async function musicRequestSources(bridge, actor, event) {
  await collectionCandidates(bridge, actor, event);
  const entry = requests.get(bridge)?.get(event?.id);
  if (!current(bridge, actor, entry) || !entry.directMusic || entry.messageId !== String(event.messageId) || event.qq !== entry.owner ||
      (entry.replyId && !entry.quotedMusic)) return {status:'source_unavailable'};
  const direct = entry.directMusic, quoted = entry.quotedMusic;
  if (direct.count && quoted?.count || !Number.isFinite(direct.count + (quoted?.count ?? 0)))
    return {status:'choose_one_media'};
  const materials = quoted?.count ? quoted : direct;
  if (!materials.count) return {status:'source_unavailable'};
  for (const row of materials.rows) candidates.set(row.source,{entry, music:row.raw});
  return {status:'available', rows:materials.rows.map(row => row.source)};
}

export async function materializeMusicExcerpt(bridge, actor, source, options) {
  const bound = candidates.get(source);
  if (!bound?.music || !current(bridge, actor, bound.entry)) return null;
  const read = bridge.opts.readMusicExcerpt ?? readMusicExcerpt;
  const bytes = await read(bridge, bound.music, bound.entry.ref, options);
  return current(bridge, actor, bound.entry) ? bytes : null;
}

export async function materializeCollectionSource(bridge, actor, source) {
  const bound = candidates.get(source);
  if (!current(bridge, actor, bound?.entry)) return null;
  if (source.kind !== 'image') return source;
  try {
    const { file, url } = bound.image;
    let direct = url;
    if (file) try {
      const result = await bridge.opts.conn.call('get_image', { file }, 5000);
      if (result?.url && allowedImageUrl(result.url)) direct = result.url;
    } catch { /* The original QQ CDN may still serve this exact image. */ }
    if (!current(bridge, actor, bound.entry)) return null;
    if (!direct) return source;
    const { bytes } = await (bridge.opts.fetchImage ?? fetchImage)(direct, MAX_IMAGE, AbortSignal.timeout(8000));
    if (!current(bridge, actor, bound.entry)) return null;
    const ext = Buffer.isBuffer(bytes) && bytes.length <= MAX_IMAGE && imageType(bytes);
    return ext ? { ...source, bytes, mediaType:'image/' + (ext === 'jpg' ? 'jpeg' : ext) } : source;
  } catch { return current(bridge, actor, bound.entry) ? source : null; }
}

export function collectionRecall(bridge, notice) {
  const account = String(bridge.opts.conn.selfId ?? '');
  if (notice?.post_type !== 'notice' || !['group_recall','friend_recall'].includes(notice.notice_type) ||
      !QQ.test(account) || (notice.self_id !== undefined && String(notice.self_id) !== account)) return null;
  const group = notice.notice_type === 'group_recall';
  const id = String(group ? notice.group_id ?? '' : notice.user_id ?? '');
  const messageId = messageIdOf(notice.message_id);
  if (!QQ.test(id) || !ID.test(messageId)) return null;
  const scope = (group ? 'group:' : 'private:') + id;
  if (group && notice.user_id !== undefined) {
    const sender = String(notice.user_id);
    const known = bridge.social?.store?.knownRecent?.(scope).findLast(row =>
      row.channel !== 'browser' && row.messageId === messageId);
    if (!QQ.test(sender) || (known && known.qq !== sender)) return null;
  }
  for (const [key, entry] of requests.get(bridge) ?? []) {
    if (entry.account === account && entry.ref.key === scope && (entry.replyId === messageId || entry.messageId === messageId))
      requests.get(bridge).delete(key);
  }
  return { account, scope, messageId };
}
