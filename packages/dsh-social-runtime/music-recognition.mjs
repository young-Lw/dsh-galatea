const ENDPOINT = 'https://api.audd.io/';
const SAMPLE_RATE = 22050;
const MAX_RESPONSE = 64 * 1024;
const result = (status, fields = {}) => ({provider: 'AudD', status, versionVerified: false, ...fields});

function configuredToken() {
  const value = process.env.GALATEA_AUDD_API_TOKEN?.trim();
  return value === 'test' ? '' : value;
}

export function musicRecognitionConfigured() {
  return Boolean(configuredToken());
}

// Only accept the exact PCM envelope produced by our local extractor. An
// arbitrary WAV can also contain tags, artwork, extra tracks or trailing data.
function audioClip(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  const samplesLength = bytes.byteLength - 44;
  if (samplesLength < 2 * SAMPLE_RATE * 2 || samplesLength > 12 * SAMPLE_RATE * 2 || samplesLength % 2) return null;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.readUInt32LE(4) !== data.length - 8 ||
      data.toString('latin1', 8, 16) !== 'WAVEfmt ' || data.readUInt32LE(16) !== 16 ||
      data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 1 ||
      data.readUInt32LE(24) !== SAMPLE_RATE || data.readUInt32LE(28) !== SAMPLE_RATE * 2 ||
      data.readUInt16LE(32) !== 2 || data.readUInt16LE(34) !== 16 ||
      data.toString('latin1', 36, 40) !== 'data' || data.readUInt32LE(40) !== samplesLength) return null;
  return data;
}

function metadata(value) {
  if (typeof value !== 'string' || value.length > 256 ||
      /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value)) return '';
  return value.trim();
}

function providerStatus(code) {
  // AudD's official SDK categorizes these numeric codes. Error envelopes may
  // echo request parameters, so never pass through their messages or bodies.
  if ([900, 901, 903].includes(code)) return 'auth_required';
  if ([902, 904, 905, 611].includes(code)) return 'quota_limited';
  if ([300, 400, 500].includes(code)) return 'unsupported_audio';
  return 'service_unavailable';
}

function interpret(body, httpStatus) {
  if (body?.status === 'error') return result(providerStatus(body.error?.error_code), {httpStatus});
  if (body?.status !== 'success') return result('invalid_response', {httpStatus});
  const raw = body.result;
  if (raw === null || (Array.isArray(raw) && raw.length === 0)) return result('no_results', {httpStatus});
  const title = metadata(raw?.title);
  if (!title) return result('invalid_response', {httpStatus});
  const candidate = {title};
  for (const field of ['artist', 'album']) {
    const value = metadata(raw[field]);
    if (value) candidate[field] = value;
  }
  if (typeof raw.release_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.release_date)) candidate.releaseDate = raw.release_date;
  if (typeof raw.timecode === 'string' && /^\d{1,3}:[0-5]\d$/.test(raw.timecode)) candidate.timecode = raw.timecode;
  const isrc = metadata(raw.isrc).toUpperCase();
  if (/^(?:[A-Z]{2}[A-Z0-9]{3}\d{7}|[A-Z]{2}-[A-Z0-9]{3}-\d{2}-\d{5})$/.test(isrc)) {
    candidate.isrc = isrc.replaceAll('-', '');
  }
  return result('match', {httpStatus, candidate});
}

export async function recognizeMusicClip(bytes, {signal, fetchImpl = fetch, token = configuredToken(), beforeUpload} = {}) {
  if (signal?.aborted) return result('cancelled');
  if (typeof token !== 'string' || !token.trim()) return result('auth_required');
  const clip = audioClip(bytes);
  if (!clip) return result('unsupported_audio');
  const form = new FormData();
  form.set('api_token', token.trim());
  form.set('file', new Blob([clip], {type: 'audio/wav'}), 'excerpt.wav');
  const timeout = AbortSignal.timeout(15_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    if (beforeUpload !== undefined) {
      // Bind the final authorization and debit to this same synchronous turn.
      let permission;
      try { permission = beforeUpload(); } catch { return result('cancelled'); }
      if (permission !== true) {
        if (permission instanceof Promise) void permission.catch(() => {});
        const known = ['disabled', 'source_unavailable', 'budget_exhausted'];
        return result(known.includes(permission) ? permission : 'cancelled');
      }
    }
    if (requestSignal.aborted) return result('cancelled');
    response = await fetchImpl(ENDPOINT, {method: 'POST', credentials: 'omit', redirect: 'error',
      headers: {accept: 'application/json'}, body: form, signal: requestSignal});
    const httpStatus = response.status;
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403].includes(httpStatus)) return result('auth_required', {httpStatus});
      if ([402, 429].includes(httpStatus)) return result('quota_limited', {httpStatus});
      if ([413, 415, 422].includes(httpStatus)) return result('unsupported_audio', {httpStatus});
      return result('service_unavailable', {httpStatus});
    }
    const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.body || mediaType !== 'application/json' || Number(response.headers.get('content-length')) > MAX_RESPONSE) {
      await response.body?.cancel();
      return result('invalid_response', {httpStatus});
    }
    const parts = [];
    let length = 0;
    for await (const part of response.body) {
      requestSignal.throwIfAborted();
      length += part.length;
      if (length > MAX_RESPONSE) return result('invalid_response', {httpStatus});
      parts.push(part);
    }
    requestSignal.throwIfAborted();
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); }
    catch { return result('invalid_response', {httpStatus}); }
    return interpret(body, httpStatus);
  } catch {
    return result(signal?.aborted ? 'cancelled' : 'service_unavailable', response ? {httpStatus: response.status} : {});
  }
}
