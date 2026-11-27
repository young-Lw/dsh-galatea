import { collectVisiblePage, safePageUrl } from './capture.mjs';
import { captureWithoutCompanion } from './companion-overlay.mjs';

export const HOST = 'com.dsh_social.browser_share';
export const TEXT_LIMIT = 2200;
export const MAX_NATIVE_BYTES = 512 * 1024;
export const MAX_IMAGE_BASE64 = 480000;

export function screenshotBlockReason(value) {
  return ['embedded_frame', 'editing', 'sensitive_field'].includes(value) ? value : undefined;
}

export function shareError(code, reason) {
  const allowed = ['SCREENSHOT_BLOCKED', 'PAGE_BLOCKED'].includes(code) ? screenshotBlockReason(reason) : undefined;
  return Object.assign(new Error(code), { code, ...(allowed ? { reason: allowed } : {}) });
}

export async function activePublicTab(api) {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (!Number.isInteger(tab?.id) || !Number.isInteger(tab?.windowId)) throw shareError('NO_ACTIVE_TAB');
  if (!safePageUrl(tab.url)) throw shareError('PAGE_BLOCKED');
  if (tab.status === 'loading' || tab.pendingUrl) throw shareError('PAGE_CHANGED');
  return tab;
}

export function sameTab(before, after) {
  return before.id === after.id && before.windowId === after.windowId && before.url === after.url;
}

export async function inspectVisiblePage(api, tab, mode, documentId, visual = false) {
  let injected;
  try {
    injected = await api.scripting.executeScript({
      target: documentId ? { tabId: tab.id, documentIds: [documentId] } : { tabId: tab.id, frameIds: [0] },
      world: 'ISOLATED',
      func: collectVisiblePage,
      args: [mode, TEXT_LIMIT, visual],
    });
  } catch {
    throw shareError(documentId ? 'PAGE_CHANGED' : 'PAGE_UNAVAILABLE');
  }
  const [main] = injected ?? [];
  if (injected?.length !== 1 || main?.frameId !== 0 || !main?.documentId ||
      (documentId && documentId !== main.documentId)) throw shareError('PAGE_CHANGED');
  const result = main.result;
  if (result?.code) throw shareError(result.code, result.reason);
  const url = safePageUrl(result?.href);
  if (!url || result.href !== tab.url || typeof result.title !== 'string' ||
      typeof result.text !== 'string' || result.text.length > TEXT_LIMIT ||
      result.title.length > 180 || !Array.isArray(result.viewport) ||
      result.viewport.length !== 6 || !result.viewport.every(Number.isFinite)) {
    throw shareError('PAGE_CHANGED');
  }
  return { documentId: main.documentId, url, ...result };
}

export async function sendNative(api, message) {
  let response;
  try {
    response = await api.runtime.sendNativeMessage(HOST, message);
  } catch {
    throw shareError('HOST_UNAVAILABLE');
  }
  if (response?.ok !== true) throw shareError(response?.code ?? 'HOST_UNAVAILABLE');
  return response;
}

export function createShareSession(api, { onInvalidate = () => {} } = {}) {
  let target;
  let currentPreview;
  let generation = 0;

  function invalidate() {
    generation++;
    currentPreview = undefined;
    onInvalidate();
  }
  const listeners = [
    [api.tabs.onActivated, ({ windowId, tabId }) => {
      if (target && windowId === target.windowId && tabId !== target.id) invalidate();
    }],
    [api.tabs.onUpdated, (id, change) => {
      if (target?.id === id && (change.status === 'loading' || change.url)) invalidate();
    }],
    [api.tabs.onRemoved, id => {
      if (target?.id === id) invalidate();
    }],
    [api.tabs.onReplaced, (_added, removed) => {
      if (target?.id === removed) invalidate();
    }],
  ];
  for (const [event, listener] of listeners) event?.addListener(listener);

  async function read(mode) {
    const before = await activePublicTab(api);
    target = before;
    currentPreview = undefined;
    const readingGeneration = ++generation;
    const result = await inspectVisiblePage(api, before, mode);
    const after = await activePublicTab(api);
    if (!sameTab(before, after) || generation !== readingGeneration) throw shareError('PAGE_CHANGED');
    currentPreview = Object.freeze({ tab: before, mode, generation: readingGeneration, ...result });
    return currentPreview;
  }

  async function revalidate(preview) {
    if (!preview || preview !== currentPreview || preview.generation !== generation) throw shareError('PAGE_CHANGED');
    const before = await activePublicTab(api);
    if (!sameTab(preview.tab, before)) throw shareError('PAGE_CHANGED');
    const result = await inspectVisiblePage(api, before, preview.mode, preview.documentId);
    const after = await activePublicTab(api);
    if (!sameTab(before, after) || preview !== currentPreview || result.href !== preview.href ||
        result.title !== preview.title || result.text !== preview.text || result.truncated !== preview.truncated ||
        JSON.stringify(result.viewport) !== JSON.stringify(preview.viewport)) {
      throw shareError('PAGE_CHANGED');
    }
  }

  async function capture(preview) {
    await revalidate(preview);
    let data;
    try {
      data = await captureWithoutCompanion(api, preview.tab.id, preview.documentId, async () => {
        await revalidate(preview);
        return api.tabs.captureVisibleTab(preview.tab.windowId, { format: 'png' });
      });
    } catch {
      throw shareError('CAPTURE_UNAVAILABLE');
    }
    await revalidate(preview);
    if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,') ||
        data.length > 28 * 1024 * 1024) throw shareError('CAPTURE_UNAVAILABLE');
    return data;
  }

  async function submit(preview, { image, replace } = {}) {
    await revalidate(preview);
    const page = { url: preview.url, title: preview.title, text: preview.text };
    if (!page.text && !image) throw shareError('PAGE_EMPTY');
    if (image) {
      if (image.mime !== 'image/jpeg' || typeof image.data !== 'string' ||
          !image.data.length || image.data.length > MAX_IMAGE_BASE64) throw shareError('IMAGE_TOO_LARGE');
      page.image = { mime: image.mime, data: image.data };
    }
    const message = { op: 'share', page };
    if (typeof replace === 'string' && /^[0-9a-f]{8}$/.test(replace)) message.replace = replace;
    if (new TextEncoder().encode(JSON.stringify(message)).length > MAX_NATIVE_BYTES) throw shareError('IMAGE_TOO_LARGE');
    return sendNative(api, message);
  }

  return {
    read, capture, submit,
    status: () => sendNative(api, { op: 'status' }),
    stop: async () => { invalidate(); return sendNative(api, { op: 'stop' }); },
    close() {
      currentPreview = undefined;
      for (const [event, listener] of listeners) event?.removeListener(listener);
    },
  };
}
