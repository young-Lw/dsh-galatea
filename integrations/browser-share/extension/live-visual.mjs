import { MAX_IMAGE_BASE64, shareError } from './session.mjs';

export const MIN_CAPTURE_MS = 6_000;
export const VISUAL_CONFIRM_MS = 60_000;
const MAX_BACKOFF_MS = 48_000;
const FRAME_EDGE = 1080;
const JPEG_PREFIX = 'data:image/jpeg;base64,';

export function visualDue(previous, viewport, textChanged, now) {
  if (now - previous.sampledAt < MIN_CAPTURE_MS) return false;
  // Confirm a still-visible frame before it becomes too old to use. This is a
  // new capture, never an age reset based only on an idle timer or old bytes.
  if (Number.isFinite(previous.confirmedAt) && now - previous.confirmedAt >= VISUAL_CONFIRM_MS) return true;
  const wait = Math.min(MAX_BACKOFF_MS, MIN_CAPTURE_MS * 2 ** previous.same);
  if (now - previous.sampledAt < wait) return false;
  const traversed = Math.max(
    Math.abs(viewport[2] - previous.x) / viewport[0],
    Math.abs(viewport[3] - previous.y) / viewport[1],
  );
  return previous.signature === null || previous.blocked || textChanged || traversed >= 0.8 ||
    now - previous.sampledAt >= 30_000;
}

export function visualSample({ now, viewport, signature, previous, textChanged = false }) {
  // Tiny differences caused by encoding or idle animation do not make a new
  // frame. Visible text changes still preserve a fresh picture for price/SKU.
  const identical = !textChanged && previous?.signature === signature;
  return {
    sampledAt: now, x: viewport[2], y: viewport[3],
    signature: identical ? previous.signature : signature,
    same: identical ? Math.min(previous.same + 1, 3) : 0,
  };
}

export async function prepareLiveImage(data) {
  if (typeof data !== 'string' || !data.startsWith(JPEG_PREFIX) || data.length > 16 * 1024 * 1024) {
    throw shareError('CAPTURE_UNAVAILABLE');
  }
  let bitmap;
  try {
    const raw = await (await fetch(data)).blob();
    bitmap = await createImageBitmap(raw);
    if (!bitmap.width || !bitmap.height) throw shareError('CAPTURE_UNAVAILABLE');
    const scale = Math.min(1, FRAME_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(bitmap.width * scale)),
      Math.max(1, Math.floor(bitmap.height * scale)));
    const context = canvas.getContext('2d', { alpha: false });
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const thumb = new OffscreenCanvas(16, 12);
    const pixels = thumb.getContext('2d', { willReadFrequently: true });
    pixels.drawImage(canvas, 0, 0, 16, 12);
    const rgba = pixels.getImageData(0, 0, 16, 12).data;
    const signatureBytes = [];
    for (let i = 0; i < rgba.length; i += 4) {
      signatureBytes.push(rgba[i] >> 5, rgba[i + 1] >> 5, rgba[i + 2] >> 5);
    }
    const hash = await crypto.subtle.digest('SHA-256', Uint8Array.from(signatureBytes));
    const signature = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
    for (const quality of [0.76, 0.63, 0.49]) {
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      if (jpeg.type !== 'image/jpeg' || Math.ceil(jpeg.size / 3) * 4 > MAX_IMAGE_BASE64) continue;
      const bytes = new Uint8Array(await jpeg.arrayBuffer());
      let encoded = '';
      for (let i = 0; i < bytes.length; i += 8192) encoded += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { image: { mime: 'image/jpeg', data: btoa(encoded) }, signature };
    }
    throw shareError('IMAGE_TOO_LARGE');
  } catch (error) {
    throw shareError(error.code ?? 'CAPTURE_UNAVAILABLE');
  } finally {
    bitmap?.close();
  }
}
