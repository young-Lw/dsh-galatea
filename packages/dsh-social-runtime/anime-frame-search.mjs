import { imageType } from './memes.mjs';

const ENDPOINT = 'https://api.trace.moe/search?anilistInfo';
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_RESPONSE = 128 * 1024;
const validPixels = (width, height) => width > 0 && height > 0 && width * height <= 32_000_000;

// Pass only the static picture. Containers may also carry text, thumbnails,
// location or additional frames. No local filenames or QQ media URLs are used.
function pngPicture(data) {
  const parts = [data.subarray(0, 8)];
  let hasPixels = false;
  for (let pos = 8, i = 0; pos + 12 <= data.length && i < 4096; i++) {
    const length = data.readUInt32BE(pos), end = pos + length + 12;
    const type = data.toString('latin1', pos + 4, pos + 8);
    if (end > data.length || ['acTL', 'fcTL', 'fdAT'].includes(type)) return null;
    if (i === 0 && type !== 'IHDR') return null;
    if (type === 'IHDR' && (i !== 0 || length !== 13 ||
        !validPixels(data.readUInt32BE(pos + 8), data.readUInt32BE(pos + 12)))) return null;
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(type)) parts.push(data.subarray(pos, end));
    if (type === 'IDAT' && length) hasPixels = true;
    if (type === 'IEND') return hasPixels && length === 0 ? Buffer.concat(parts) : null;
    pos = end;
  }
  return null;
}

function jpegPicture(data) {
  const parts = [data.subarray(0, 2)];
  let pos = 2, framed = false, scanned = false;
  for (let count = 0; pos + 1 < data.length && count < 4096; count++) {
    if (data[pos++] !== 0xff) return null;
    while (pos < data.length && data[pos] === 0xff) pos++;
    const start = pos - 1, marker = data[pos++];
    if (marker === 0xd9) return framed && scanned ? Buffer.concat([...parts, data.subarray(start, pos)]) : null;
    if (pos + 2 > data.length) return null;
    const length = data.readUInt16BE(pos), end = pos + length;
    if (length < 2 || end > data.length) return null;
    if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef)) { pos = end; continue; }
    if (![0xc0, 0xc1, 0xc2, 0xc4, 0xdb, 0xdd, 0xda].includes(marker)) return null;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (framed || length < 8 || !validPixels(data.readUInt16BE(pos + 5), data.readUInt16BE(pos + 3))) return null;
      framed = true;
    }
    parts.push(data.subarray(start, end));
    pos = end;
    if (marker !== 0xda) continue;
    if (!framed) return null;
    scanned = true;
    // A JPEG scan may include escaped FF bytes and restart markers. Keep
    // progressive scans intact and resume filtering at the next real marker.
    const scan = pos;
    for (;;) {
      const next = data.indexOf(0xff, pos);
      if (next < 0) return null;
      pos = next + 1;
      while (data[pos] === 0xff) pos++;
      if (data[pos] === 0 || (data[pos] >= 0xd0 && data[pos] <= 0xd7)) { pos++; continue; }
      parts.push(data.subarray(scan, next));
      pos = next;
      break;
    }
  }
  return null;
}

function webpPicture(data) {
  const end = data.readUInt32LE(4) + 8;
  if (end > data.length) return null;
  const parts = [];
  let hasPixels = false, pos = 12, extended = false;
  for (let i = 0; pos + 8 <= end && i < 1024; i++) {
    const type = data.toString('latin1', pos, pos + 4), size = data.readUInt32LE(pos + 4);
    const next = pos + 8 + size + (size % 2);
    if (next > end || type === 'ANIM' || type === 'ANMF') return null;
    if (type === 'VP8X') {
      if (pos !== 12 || size !== 10 || (data[pos + 8] & 2) ||
          !validPixels(1 + data.readUIntLE(pos + 12, 3), 1 + data.readUIntLE(pos + 15, 3))) return null;
      const header = Buffer.from(data.subarray(pos, next));
      header[8] &= 0x10; // keep alpha; all ancillary metadata is removed
      header.fill(0, 9, 12);
      parts.push(header);
      extended = true;
    } else if (['VP8 ', 'VP8L', 'ALPH'].includes(type)) {
      const offset = pos + 8;
      if (!size || hasPixels || (type === 'ALPH' && !extended)) return null;
      if (type === 'VP8 ' && (size < 10 || data.readUIntBE(offset + 3, 3) !== 0x9d012a ||
          !validPixels(data.readUInt16LE(offset + 6) & 0x3fff, data.readUInt16LE(offset + 8) & 0x3fff))) return null;
      if (type === 'VP8L') {
        if (size < 5 || data[offset] !== 0x2f) return null;
        const dimensions = data.readUInt32LE(offset + 1);
        if (!validPixels(1 + (dimensions & 0x3fff), 1 + (dimensions >>> 14 & 0x3fff))) return null;
      }
      parts.push(data.subarray(pos, pos + 8 + size));
      if (size % 2) parts.push(Buffer.alloc(1));
      if (type !== 'ALPH') hasPixels = true;
    }
    pos = next;
  }
  if (!hasPixels || pos !== end) return null;
  const result = Buffer.concat([data.subarray(0, 12), ...parts]);
  result.writeUInt32LE(result.length - 8, 4);
  return result;
}

const pictures = {png: pngPicture, jpg: jpegPicture, webp: webpPicture};
const answer = (status, extra = {}) => ({provider: 'trace.moe', status, candidates: [], ...extra});
const seconds = value => Number.isFinite(value) && value >= 0;
const textField = (value, max) => typeof value === 'string' && value.length <= max &&
  !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value) ? value.trim() : '';

function episodeField(value) {
  if (Number.isFinite(value) && value >= 0) return value;
  return textField(value, 48) || null;
}

function candidate(raw) {
  if (!raw || !Number.isFinite(raw.similarity) || raw.similarity < 0 || raw.similarity > 1) return null;
  const id = raw.anilist?.id ?? raw.anilist;
  const titles = raw.anilist?.title;
  const title = [titles?.native, titles?.romaji, titles?.english].map(t => textField(t, 240)).find(Boolean);
  const item = {similarity: raw.similarity};
  if (Number.isSafeInteger(id) && id > 0) item.anilistId = id;
  if (title) item.title = title;
  if (!item.anilistId && !title) return null;
  const episode = Array.isArray(raw.episode) && raw.episode.length <= 12 && raw.episode.length > 0
    ? raw.episode.map(episodeField) : episodeField(raw.episode);
  if (episode !== null && !(Array.isArray(episode) && episode.includes(null))) item.episode = episode;
  for (const k of ['from', 'at', 'to']) if (seconds(raw[k])) item[k] = raw[k];
  if (item.to < item.from) { delete item.from; delete item.to; }
  return item;
}

function interpret(body, httpStatus) {
  if (body?.error !== '' || !Array.isArray(body.result) || !Number.isSafeInteger(body.frameCount) ||
      body.frameCount < 0) return answer('invalid_response', {httpStatus});
  const details = {httpStatus, frameCount: body.frameCount};
  if (!body.result.length) return answer('no_results', details);
  if (!body.frameCount) return answer('invalid_response', details);
  const rows = body.result.map(candidate);
  if (rows.some(row => !row)) return answer('invalid_response', details);
  rows.sort((a, b) => b.similarity - a.similarity);
  const candidates = [], seen = new Set();
  for (const row of rows) {
    const key = JSON.stringify([row.anilistId ?? row.title, row.episode, row.from, row.at, row.to]);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(row);
    if (candidates.length >= 3) break;
  }
  // The provider cautions that scores below .90 are usually wrong. A close
  // runner-up also leaves the *scene* uncertain, even within one series.
  let status = 'match';
  if (candidates[0].similarity < 0.90) status = 'weak';
  else if (candidates[1] && candidates[0].similarity - candidates[1].similarity <= .020000001) status = 'ambiguous';
  return answer(status, {...details, candidates});
}

export async function lookupAnimeFrame(bytes, {signal, fetchImpl = fetch, beforeUpload} = {}) {
  if (signal?.aborted) return answer('cancelled');
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_IMAGE) return answer('unsupported_image');
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = imageType(data);
  const picture = pictures[format]?.(data);
  if (!picture) return answer('unsupported_image');
  const timeout = AbortSignal.timeout(15_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    if (beforeUpload !== undefined) {
      // The caller binds the current source, authorization and budget debit
      // in the same synchronous turn as dispatch. Async approval is stale.
      let permission;
      try { permission = beforeUpload(); }
      catch { return answer('cancelled'); }
      if (permission !== undefined && permission !== true) {
        if (permission instanceof Promise) void permission.catch(() => {});
        return answer(['budget_exhausted', 'disabled', 'source_unavailable'].includes(permission) ? permission : 'cancelled');
      }
    }
    if (requestSignal.aborted) return answer('cancelled');
    response = await fetchImpl(ENDPOINT, {method: 'POST', redirect: 'error', credentials: 'omit',
      headers: {'content-type': format === 'jpg' ? 'image/jpeg' : 'image/' + format, accept: 'application/json'},
      body: picture, signal: requestSignal});
    const httpStatus = response.status;
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
        Number(response.headers.get('content-length')) > MAX_RESPONSE || !response.body) {
      await response.body?.cancel();
      if ([402, 429].includes(httpStatus)) return answer('quota_limited', {httpStatus,
        limit: httpStatus === 402 ? 'quota_or_concurrency' : 'rate'});
      if ([400, 413, 415, 422].includes(httpStatus)) return answer('unsupported_image', {httpStatus});
      return answer(response.ok ? 'invalid_response' : 'service_unavailable', {httpStatus});
    }
    const parts = [];
    let size = 0;
    for await (const part of response.body) {
      requestSignal.throwIfAborted();
      size += part.length;
      if (size > MAX_RESPONSE) return answer('invalid_response', {httpStatus});
      parts.push(part);
    }
    requestSignal.throwIfAborted();
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); }
    catch { return answer('invalid_response', {httpStatus}); }
    return interpret(body, httpStatus);
  } catch {
    return answer(signal?.aborted ? 'cancelled' : 'service_unavailable', response ? {httpStatus: response.status} : {});
  }
}
