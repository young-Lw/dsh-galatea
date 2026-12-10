import { mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { allowedImageUrl } from './memes.mjs';
import { runMedia } from './video-media.mjs';

const MAX_INPUT = 20 * 1024 * 1024;
const RATE = 22050;
export const MUSIC_CLIP_SECONDS = 12;
export const MUSIC_MAX_OFFSET = 600;
const audioName = /\.(?:mp3|wav|flac|ogg|opus|m4a|aac)$/iu;
const fail = code => Object.assign(new Error(code), {code});

export function classifyMusicSegment(segment) {
  if (segment?.type === 'record' || segment?.type === 'video') return segment.type;
  if (segment?.type !== 'file') return null;
  const name = segment.data?.name ?? segment.data?.file_name ?? segment.data?.file;
  return typeof name === 'string' && name.length <= 255 && audioName.test(name) ? 'audio_file' : null;
}

function opaqueId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_{}().-]{1,220}$/.test(value) && !/^\.+$/.test(value);
}

function allowedMediaUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !allowedImageUrl(raw)) return false;
  const host = new URL(raw).hostname;
  return /^(?:multimedia\.nt\.qq\.com(?:\.cn)?|(?:[a-z0-9-]+\.)*(?:ftn\.qq\.com|qpic\.cn|gtimg\.cn))$/i.test(host);
}

export async function downloadQQMedia(url, signal, fetcher, maxBytes = MAX_INPUT, allowUrl = allowedMediaUrl) {
  // Use only the QQ media host from this exact segment or its OneBot lookup.
  // Reject each off-host redirect before connecting. Never send account headers.
  for (let hops = 0; hops < 3; hops++) {
    if (!allowUrl(url)) throw fail('MUSIC_MEDIA_SOURCE_REJECTED');
    signal.throwIfAborted();
    const response = await fetcher(url, {signal, redirect:'manual', credentials:'omit'});
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const next = response.headers.get('location');
      if (!next) throw fail('MUSIC_MEDIA_UNAVAILABLE');
      url = new URL(next, url).href;
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw fail('MUSIC_MEDIA_UNAVAILABLE');
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body.cancel();
      throw fail('MUSIC_MEDIA_TOO_LARGE');
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      total += chunk.length;
      if (total > maxBytes) throw fail('MUSIC_MEDIA_TOO_LARGE');
      chunks.push(Buffer.from(chunk));
    }
    if (total === 0) throw fail('MUSIC_MEDIA_UNAVAILABLE');
    return Buffer.concat(chunks, total);
  }
  throw fail('MUSIC_MEDIA_SOURCE_REJECTED');
}

// The caller owns QQ provenance, permission, selection and consent. This layer
// accepts one original segment and a trusted scope, never model-provided paths.
export async function readBoundMusicBytes(bridge, segment, ref, signal = AbortSignal.timeout(12000)) {
  const kind = classifyMusicSegment(segment);
  if (!kind || !['private','group'].includes(ref?.kind) || !/^[1-9]\d{4,14}$/.test(ref.id)) throw fail('MUSIC_MEDIA_UNAVAILABLE');
  signal.throwIfAborted();
  if (bridge.stopped) throw fail('MUSIC_MEDIA_CANCELLED');
  const data = segment.data ?? {};
  const size = Number(data.file_size ?? data.size);
  if (size > MAX_INPUT) throw fail('MUSIC_MEDIA_TOO_LARGE');
  const id = data.file_id ?? data.file;
  const get = async (action, params) => {
    signal.throwIfAborted();
    if (bridge.stopped) throw fail('MUSIC_MEDIA_CANCELLED');
    try { return await bridge.opts.conn.call(action, params, 4500); } catch { return null; }
  };
  let result;
  if (kind === 'record') {
    if (opaqueId(id)) result = await get('get_record', {file:id, out_format:'wav'});
  } else if (kind === 'audio_file') {
    // Some group file IDs start with a slash. They are valid only in the
    // group-scoped API; never hand such a value to a general file resolver.
    const groupFileId = typeof id === 'string' && /^\/[a-f0-9-]{32,36}$/i.test(id);
    if (ref.kind === 'group' && (opaqueId(id) || groupFileId)) {
      const params = {group_id:ref.id, file_id:id};
      if (Number.isSafeInteger(data.busid) && data.busid >= 0) params.busid = data.busid;
      result = await get('get_group_file_url', params);
    } else if (ref.kind === 'private' && opaqueId(id)) {
      result = await get('get_private_file_url', {user_id:ref.id, file_id:id});
    }
  }
  if (!result?.base64 && !result?.url && !allowedMediaUrl(data.url) && kind !== 'record' && opaqueId(id)) {
    result = await get('get_file', {file:id});
  }
  signal.throwIfAborted();
  if (bridge.stopped) throw fail('MUSIC_MEDIA_CANCELLED');
  if (typeof result?.base64 === 'string' && result.base64.length) {
    const raw = result.base64;
    if (raw.length > Math.ceil(MAX_INPUT / 3) * 4) throw fail('MUSIC_MEDIA_TOO_LARGE');
    if (raw.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw fail('MUSIC_MEDIA_UNAVAILABLE');
    const bytes = Buffer.from(raw, 'base64');
    if (bytes.length > MAX_INPUT) throw fail('MUSIC_MEDIA_TOO_LARGE');
    return bytes;
  }
  const url = result?.url || data.url;
  if (!url) throw fail('MUSIC_MEDIA_UNAVAILABLE');
  return downloadQQMedia(url, signal, bridge.opts.fetcher ?? fetch);
}

function demuxer(bytes) {
  const tag = (start, end) => bytes.toString('latin1', start, end);
  if (tag(0,4) === 'RIFF' && tag(8,12) === 'WAVE') return 'wav';
  if (['ftyp','styp'].includes(tag(4,8))) return 'mov';
  if (tag(0,4) === 'OggS') return 'ogg';
  if (tag(0,4) === 'fLaC') return 'flac';
  if (tag(0,3) === 'FLV') return 'flv';
  if (bytes.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
  if (bytes[0] === 255 && (bytes[1] & 0xf6) === 0xf0) return 'aac';
  if (tag(0,3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)) return 'mp3';
  throw fail('MUSIC_MEDIA_FORMAT_UNSUPPORTED');
}

// Wrapping raw mono PCM ourselves keeps the upload independent of container
// metadata, embedded artwork and FFmpeg's optional WAV metadata chunks.
function wavFromPcm(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function removeScratchFile(file) {
  // runMedia kills cancelled children. Windows can hold a handle briefly
  // until the killed process exits; delete only our two known temporary files.
  for (let attempt = 0; ; attempt++) {
    try { return await rm(file, {force:true}); } catch (error) {
      if (attempt >= 4 || !['EPERM','EBUSY','EACCES'].includes(error.code)) throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

export async function extractMusicExcerpt(bytes, {ffmpeg, startSeconds = 0, signal} = {}) {
  if (!Number.isInteger(startSeconds) || startSeconds < 0 || startSeconds > MUSIC_MAX_OFFSET) throw fail('MUSIC_MEDIA_RANGE_INVALID');
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) throw fail('MUSIC_MEDIA_UNAVAILABLE');
  if (bytes.length > MAX_INPUT) throw fail('MUSIC_MEDIA_TOO_LARGE');
  const format = demuxer(bytes);
  if (typeof ffmpeg !== 'string' || !isAbsolute(ffmpeg) || !(await stat(ffmpeg).catch(() => null))?.isFile()) {
    throw fail('MUSIC_DECODER_UNAVAILABLE');
  }
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'music-excerpt-'));
  const input = join(dir, 'source.bin');
  const output = join(dir, 'clip.pcm');
  const maxBytes = RATE * 2 * MUSIC_CLIP_SECONDS;
  try {
    await writeFile(input, bytes, {flag:'wx', mode:0o600});
    // A seekable source also handles MP4s with a trailing moov index. Force a
    // signature-checked demuxer, prohibit network protocols and external MOV refs.
    await runMedia(ffmpeg, ['-nostdin','-n','-v','error','-max_alloc','16777216',
      '-protocol_whitelist','file','-f',format,...(format === 'mov' ? ['-enable_drefs','0','-use_absolute_path','0'] : []),
      '-ss',String(startSeconds),'-threads','1','-i',input,'-t',String(MUSIC_CLIP_SECONDS),
      '-map','0:a:0','-vn','-sn','-dn','-map_metadata','-1','-map_chapters','-1',
      '-threads','1','-ac','1','-ar',String(RATE),'-c:a','pcm_s16le','-f','s16le','-fs',String(maxBytes),output],
    {signal,timeout:12000,maxOutput:4096});
    signal?.throwIfAborted();
    const size = (await stat(output)).size;
    if (size < RATE * 2 * 2 || size > maxBytes || size % 2) throw fail('MUSIC_CLIP_UNUSABLE');
    return wavFromPcm(await readFile(output));
  } finally {
    await Promise.all([removeScratchFile(input), removeScratchFile(output)]);
    await rmdir(dir);
  }
}

export async function readMusicExcerpt(bridge, segment, ref, options = {}) {
  const signals = [AbortSignal.timeout(20000), options.signal].filter(Boolean);
  const signal = AbortSignal.any(signals);
  const bytes = await readBoundMusicBytes(bridge, segment, ref, signal);
  if (bridge.stopped) throw fail('MUSIC_MEDIA_CANCELLED');
  return extractMusicExcerpt(bytes, {...options, signal});
}
