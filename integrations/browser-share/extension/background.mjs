import { createLiveShare } from './live-share.mjs';
import { screenshotBlockReason } from './session.mjs';

const live = createLiveShare(chrome);
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const work = live.message(message, sender);
  if (!work) return false;
  work.then(value => respond({ ok: true, value }), error => {
    const code = error?.code || 'BRIDGE_ERROR';
    const reason = ['SCREENSHOT_BLOCKED', 'PAGE_BLOCKED'].includes(code) ? screenshotBlockReason(error?.reason) : undefined;
    respond({ ok: false, code, ...(reason ? { reason } : {}) });
  });
  return true;
});
