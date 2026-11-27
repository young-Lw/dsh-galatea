export const BROWSER_LIVE_IMAGE_MAX_AGE_MS = 90_000;
const IMAGE_LIMIT = 2;
const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;

function validRef(block) {
  const ref = block?.attachment;
  return block?.type === 'image' && ref && /^sha256:[a-f0-9]{64}$/.test(ref.attachmentId) &&
    MEDIA_TYPES.has(ref.mediaType) && Number.isSafeInteger(ref.bytes) && ref.bytes > 0 &&
    Number.isSafeInteger(ref.width) && ref.width > 0 && Number.isSafeInteger(ref.height) && ref.height > 0;
}

function noImage(visualStatus) {
  const explanation = {
    off: '本次陪读没有开启截图，只收到页面文字。',
    text_only: '本次共享只有文字，没有附图。',
    pending: '本次截图尚未同步，只有已收到的页面文字。',
    stale: '已有截图超过当前画面时效，本轮未附带；不能用旧画面描述现在。',
    unavailable: '本次截图未能进入模型输入，只有页面文字；不能声称看到了图像内容。',
  }[visualStatus];
  return { content: [{ type: 'text', text: '[网页图像状态] ' + explanation }],
    images: 0, latestImageAt: null, visualStatus };
}

/**
 * Admit at most two browser frames through the same image provider as QQ/video.
 * The host may retain its content-addressed attachment objects. This helper does
 * not put them in an Agent session or delete shared objects when a claim ends.
 * Page ownership, permission and revision are checked by the caller's claim.
 */
export async function prepareBrowserVisualEvidence(ctx, rows, {
  signal, current, now = Date.now, limit = IMAGE_LIMIT,
} = {}) {
  function checkCurrent() {
    signal?.throwIfAborted();
    if (typeof current !== 'function' || current() !== true) throw Error('SHARE_VISUAL_REVOKED');
  }
  checkCurrent();
  if (!Array.isArray(rows) || !rows.length || rows.length > IMAGE_LIMIT ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > IMAGE_LIMIT) return noImage('unavailable');
  const time = now();
  if (!validTime(time)) return noImage('unavailable');
  const candidates = [];
  let hasLiveVisual = false, hasStale = false, hasMalformed = false;
  for (const row of rows) {
    const live = Number.isSafeInteger(row?.pageRevision) && row.pageRevision > 0;
    if (live && row.visual !== true) continue;
    hasLiveVisual ||= live;
    const frames = live ? (Array.isArray(row.frames) ? row.frames.slice(-IMAGE_LIMIT) : []) :
      (row?.image ? [{ image: row.image, at: row.capturedAt }] : []);
    const usable = [];
    for (const frame of frames) {
      if (!validTime(frame?.at) || frame.at > time ||
          !frame.image || typeof frame.image.data !== 'string' || !MEDIA_TYPES.has(frame.image.mime)) {
        hasMalformed = true;
        continue;
      }
      if (live && time - frame.at > BROWSER_LIVE_IMAGE_MAX_AGE_MS) {
        hasStale = true;
        continue;
      }
      usable.push({ ...frame, row, live });
    }
    // A comparison of two explicitly shared pages must retain both sources.
    candidates.push(...(rows.length === 1 ? usable : usable.slice(-1)));
  }
  const selected = candidates.slice(-limit);
  if (!selected.length) {
    if (hasMalformed) return noImage('unavailable');
    if (hasStale) return noImage('stale');
    if (hasLiveVisual) return noImage('pending');
    return noImage(rows.some(row => row?.pageRevision) ? 'off' : 'text_only');
  }
  let admitted;
  try {
    checkCurrent();
    const attachments = ctx?.get?.('attachments') ?? ctx?.attachments;
    if (typeof attachments?.admitPromptContent !== 'function') return noImage('unavailable');
    admitted = await attachments.admitPromptContent(selected.map(({ image }) => ({
      type: 'image', mediaType: image.mime, data: image.data, name: 'shared-page.jpg',
    })));
  } catch {
    // A revoked claim or caller cancellation is not an image failure/fallback.
    checkCurrent();
    return noImage('unavailable');
  }
  checkCurrent();
  if (!Array.isArray(admitted) || admitted.length !== selected.length || !admitted.every(validRef)) {
    return noImage('unavailable');
  }
  const readyAt = now();
  if (!validTime(readyAt) || selected.some(frame => frame.at > readyAt)) return noImage('unavailable');
  const ready = selected.map((frame, index) => ({ ...frame, block: admitted[index] }))
    .filter(frame => !frame.live || readyAt - frame.at <= BROWSER_LIVE_IMAGE_MAX_AGE_MS);
  if (!ready.length) return noImage('stale');
  const content = [];
  for (let index = 0; index < ready.length; index++) {
    const { row, at, live, block } = ready[index];
    const ageSeconds = Math.max(0, Math.floor((readyAt - at) / 1000));
    const relation = live ? (index === ready.length - 1 ? '最近收到的画面' : '此前收到的画面') : '本人提交的固定截图';
    const textTime = validTime(row.capturedAt) && row.capturedAt <= readyAt
      ? '；页面文字同步于 ' + new Date(row.capturedAt).toISOString() : '';
    content.push({ type: 'text', text: '[网页截图 ' + (index + 1) + '/' + ready.length +
      '，共享 ' + String(row.id) + '] ' + relation + '，同步于 ' + new Date(at).toISOString() +
      '，图龄 ' + ageSeconds + ' 秒' + textTime + '。画面仅证明这一时刻的可见内容；它与 QQ 图片来源不同。' },
    // Only the validated image reference is forwarded; never pass arbitrary
    // extra output from an attachment implementation into the model request.
    { type: 'image', attachment: block.attachment });
  }
  return { content, images: ready.length, latestImageAt: Math.max(...ready.map(frame => frame.at)),
    visualStatus: 'attached' };
}
