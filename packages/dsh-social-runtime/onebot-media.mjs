import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fetchImage, allowedImageUrl, imageType } from './memes.mjs';
import { segmentsOf } from './onebot-text.mjs';
import { classifyMusicSegment } from './music-recognition-media.mjs';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export function safeMediaName(value, fallback = 'attachment') {
  const candidate = String(value ?? '').split(/[\\/]/).at(-1).split('?')[0].replace(/[\x00-\x1f<>:"|?*]/g, '_').slice(0, 80).trim();
  return !candidate || /^\.+$/.test(candidate) ? fallback : candidate;
}
export async function packLocalImage(file, maxBytes = 8388608) {
  const info = await stat(file); if (!info.isFile() || info.size > maxBytes) throw new Error('ONEBOT_IMAGE_INVALID');
  const bytes = await readFile(file);
  if (bytes.length > maxBytes || !imageType(bytes)) throw new Error('ONEBOT_IMAGE_INVALID');
  return { url: 'base64://' + bytes.toString('base64'), bytes: bytes.length, name: basename(file) };
}
async function fetchFile(url, signal, fetcher = fetch) {
  for (let redirects = 0; redirects < 4; redirects++) {
    if (!allowedImageUrl(url)) throw new Error('ONEBOT_MEDIA_SOURCE_REJECTED');
    const response = await fetcher(url, { signal, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel(); url = new URL(response.headers.get('location'), url).href; continue;
    }
    if (!response.ok || !response.body) throw new Error('ONEBOT_MEDIA_UNAVAILABLE');
    if (Number(response.headers.get('content-length')) > MAX_FILE_BYTES) { await response.body.cancel(); throw new Error('ONEBOT_MEDIA_TOO_LARGE'); }
    let size = 0; const chunks = [];
    for await (const chunk of response.body) {
      signal.throwIfAborted(); size += chunk.length;
      if (size > MAX_FILE_BYTES) throw new Error('ONEBOT_MEDIA_TOO_LARGE');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new Error('ONEBOT_MEDIA_REDIRECT_LIMIT');
}
function decodeBase64(value) {
  const raw = value.replace(/^base64:\/\//, '');
  if (raw.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) throw new Error('ONEBOT_MEDIA_INVALID');
  const bytes = Buffer.from(raw, 'base64'); if (bytes.length > MAX_FILE_BYTES) throw new Error('ONEBOT_MEDIA_TOO_LARGE'); return bytes;
}
function sameQuoteScope(quoted, ref, selfId) {
  if (quoted?.message_type !== ref.kind) return false;
  if (ref.kind === 'group') return String(quoted.group_id ?? '') === ref.id;
  const user = String(quoted.user_id ?? quoted.sender?.user_id ?? '');
  return user === ref.id || (user === selfId && String(quoted.target_id ?? '') === ref.id);
}
export async function resolveInboundMedia(bridge, msg, chat, {musicRequest=false}={}) {
  // For a song lookup the recognition tool fetches exactly the selected sound
  // after checking the request. Images and ordinary documents keep their usual path.
  const include = seg => ['image','file'].includes(seg.type) && !(musicRequest && classifyMusicSegment(seg) === 'audio_file');
  const media = segmentsOf(msg.message).filter(include).slice(0, 4);
  const replyId = String(segmentsOf(msg.message).find(s => s.type === 'reply')?.data?.id ?? '');
  if (/^-?\d{1,24}$/.test(replyId) && media.length < 4 && !bridge.social?.isWithdrawnQQSource?.(chat.ref.key,replyId)) {
    try {
      const quoted = await bridge.opts.conn.call('get_msg', { message_id: replyId }, 5000);
      if (!bridge.social?.isWithdrawnQQSource?.(chat.ref.key,replyId) && sameQuoteScope(quoted, chat.ref, bridge.opts.conn.selfId)) media.push(...segmentsOf(quoted.message).filter(include).slice(0, 4 - media.length));
    } catch {}
  }
  const blocks = [], parts = [], notes = [], signal = AbortSignal.timeout(15000);
  const attachments = bridge.opts.ctx?.get?.('attachments') ?? bridge.opts.ctx?.attachments;
  let fileCount = 0;
  for (const seg of media) {
    if (bridge.stopped || signal.aborted) break;
    const data = seg.data ?? {}, fileRef = String(data.file ?? '');
    try {
      if (seg.type === 'image') {
        let info = {};
        if (fileRef) try { info = await bridge.opts.conn.call('get_image', { file: fileRef }, 7000); } catch {}
        const { bytes, ext } = await (bridge.opts.fetchImage ?? fetchImage)(info?.url || data.url, MAX_IMAGE_BYTES, signal);
        if (bridge.stopped || !attachments?.admitPromptContent) { notes.push('[图片未能加载，不能猜测内容]'); continue; }
        const part = { type: 'image', mediaType: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext, data: bytes.toString('base64'), name: 'qq-image.' + ext };
        const admitted = (await attachments.admitPromptContent([part])).filter(p => p.type === 'image').slice(0, 1);
        if (admitted.length) { blocks.push(...admitted); parts.push(part); notes.push('[已加载图片]'); }
        else notes.push('[图片未能加载，不能猜测内容]');
      } else if (fileCount++ < 1) {
        // An attachment is input data, never a host-local path or an executable.
        // The model has no generic file tool; existing social tools retain their
        // own file access boundaries. We only keep a bounded received artifact.
        let bytes;
        if (chat.ref.kind === 'private') try {
          const direct = await bridge.opts.conn.call('get_private_file_url', { user_id: chat.ref.id, file_id: fileRef }, 5000);
          if (direct?.url) bytes = await fetchFile(direct.url, signal, bridge.opts.fetcher);
        } catch {}
        if (!bytes) {
          const info = await bridge.opts.conn.call('get_file', { file: fileRef }, 5000);
          if (typeof info?.base64 === 'string') bytes = decodeBase64(info.base64);
          else bytes = await fetchFile(info?.url, signal, bridge.opts.fetcher);
        }
        if (bridge.stopped) break;
        const inbox = join(chat.cwd, 'napcat-inbox'); await mkdir(inbox, { recursive: true });
        const name = safeMediaName(data.name ?? fileRef), file = join(inbox, randomUUID() + '-' + name);
        await writeFile(file, bytes, { flag: 'wx' });
        notes.push('[收到文件：' + name + '，未解析正文，不能声称已阅读]');
      }
    } catch { notes.push(seg.type === 'image' ? '[图片未能加载，不能猜测内容]' : '[文件未能取得，不能声称已阅读]'); }
  }
  return { blocks, parts, notes };
}
