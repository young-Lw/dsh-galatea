import { pixelCrop } from './capture.mjs';
import { createShareSession, MAX_IMAGE_BASE64, screenshotBlockReason } from './session.mjs';
import { LIVE_STATE } from './live-share.mjs';
import { mountPanelChat } from './panel-chat.mjs';

const el = id => document.getElementById(id);
const errors = {
  NO_ACTIVE_TAB: '请打开要共享的网页。',
  PAGE_BLOCKED: '此页不能共享。请选择可公开访问的 HTTPS 网页。',
  PAGE_CHANGED: '页面或选区已变化，请重新预览。',
  PAGE_EMPTY: '当前画面没有可读取的文字。可以勾选「一起看画面」，或滚动到有文字的区域。',
  PAGE_UNAVAILABLE: '浏览器没有授予此页的读取权限。',
  PAGE_REAUTHORIZE: '已离开原网站，陪读已结束。请在新网站点开扩展，再确认开始陪读。',
  PAGE_RESUME_FAILED: '新页面未能自动续接，旧页面共享已停止。请在当前页重新开始陪读。',
  SELECT_TEXT: '请先在网页上选中要共享的可见文字。',
  CAPTURE_UNAVAILABLE: '当前页面没有可用截图。',
  SCREENSHOT_BLOCKED: '当前画面有受限内容。可以只共享可见文字。',
  HOST_UNAVAILABLE: '本机共享桥接未连接。请核对安装说明和 DSH 状态。',
  'bridge-unavailable': '本机共享桥接未连接。请核对安装说明和 DSH 状态。',
  'runtime-unavailable': 'DSH 网页共享服务未连接。请确认 DSH 已启动。',
  'runtime-timeout': 'DSH 网页共享服务没有及时响应。请刷新状态。',
  'not-paired': '扩展尚未与本机 DSH 配对。请按安装说明配对。',
  'origin-denied': '本机桥接拒绝了扩展身份。请检查加载的是项目自带扩展。',
  'native-size': '共享内容超出大小限制。请选择更小的截图区域。',
  UNPAIRED: '网页共享尚未配对。请按安装说明配对。',
  BRIDGE_ERROR: '本机共享桥接无法处理本次请求。请刷新状态。',
  DISABLED: '本机共享已关闭。可在「全局设置 → 联网查证」启用。',
  BAD_REQUEST: '本机共享组件版本可能不一致。请核对扩展与 DSH 安装版本。',
  BAD_PAGE: '这次预览包含无效的页面资料。请重新预览。',
  SHARE_CHANGED: '共享状态或旧编号已变化。请重新预览后提交。',
  LIVE_ALREADY_ACTIVE: '本机已有一页陪读。请结束当前陪读后再开始。',
  BAD_IMAGE: '本机拒绝了这张裁剪图。请重新裁剪。',
  IMAGE_TOO_LARGE: '裁剪图超出大小限制，请选择更小的区域。',
  SCREENSHOT_DISABLED: '截图关闭。可在控制台「全局设置 → 联网查证」打开「允许共享截图」。',
  BAD_CROP: '请选择有效的裁剪区域。',
};
const screenshotReasons = {
  embedded_frame: '当前画面含嵌入框架，截图已暂停；可先滚动离开该区域。',
  editing: '当前画面正在编辑或含未发送文字，截图已暂停；提交或清空并移开焦点后继续。',
  sensitive_field: '当前画面含密码、验证码或支付等敏感控件，截图已暂停。',
};
const controls = ['read-view', 'read-once-view', 'read-selection', 'capture', 'apply-crop', 'cancel-crop', 'remove-image',
  'submit', 'live-start', 'live-stop', 'live-visual', 'live-chat', 'live-overlay', 'live-overlay-toggle', 'stop', 'status-refresh'];
const edgeNames = ['left', 'top', 'right', 'bottom'];
let preview;
let preparingLive = false;
let captureImage;
let image;
let latest;
let busy = false;
let available = false;
let screenshotAllowed = false;
let drag;
let liveSession;
let inlinePage;
let portraitPage;
const privateChat = mountPanelChat(document,liveAction);

// Draw a single still of the approved local skin inside the toolbar. No URL,
// storage entry or animation is needed, and the generic icon survives failure.
async function updatePortrait(session) {
  const canvas = el('brand-portrait');
  const page = session?.overlay && !session.navigating ? session.id : null;
  if (page !== portraitPage) {
    portraitPage = page;
    canvas.hidden = true;
    el('brand-icon').hidden = false;
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  }
  const image = session?.overlayPortrait;
  if (!page || !canvas.hidden || typeof image !== 'string' ||
      image.length > 175000 || !image.startsWith('iVBORw0KGgo')) return;
  let bitmap;
  try {
    const bytes = Uint8Array.from(atob(image), char => char.charCodeAt(0));
    bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    if (portraitPage !== page) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    context.drawImage(bitmap, 0, 0);
    canvas.hidden = false;
    el('brand-icon').hidden = true;
  } catch { /* Retain the bundled icon for a missing or stale display image. */ }
  finally { bitmap?.close(); }
}

async function liveAction(action, options = {}) {
  const response = await chrome.runtime.sendMessage({ type: 'galatea-live-' + action, ...options });
  if (response?.ok !== true) throw Object.assign(new Error(), { code: response?.code ?? 'HOST_UNAVAILABLE',
    ...(screenshotBlockReason(response?.reason) ? { reason: screenshotBlockReason(response.reason) } : {}) });
  return response.value;
}

function showLive(session) {
  if (!session?.overlay || session.navigating || session.id!==inlinePage || session.inlineChatOpen===false) inlinePage=undefined;
  if (session?.inlineChatOpen===true) inlinePage=session.id;
  const chattingInline=Boolean(inlinePage);
  liveSession = session ?? null;
  void updatePortrait(session);
  el('intro-caption').textContent = session?.overlay
    ? '点伙伴聊天，拖动换位置，右键打开设置。'
    : session ? '一起看当前页，也可以接着私聊。' : '选一页，和你的角色一起看。';
  el('live-overlay-toggle').textContent = session?.overlay ? '收起网页伙伴' : '显示网页伙伴';
  el('live-overlay-toggle').setAttribute('aria-pressed',String(Boolean(session?.overlay)));
  const fallback = Boolean(session?.overlay && !session.overlayVisible && !session.navigating);
  el('live-overlay-note').hidden = !fallback && !chattingInline;
  if (chattingInline) el('live-overlay-note').textContent = '当前对话在角色旁。收起网页输入框后，也可以在这里继续聊。';
  else if (fallback) el('live-overlay-note').textContent = '当前页未能显示伙伴，可以继续在这里管理陪读。';
  el('live-entry').hidden = Boolean(session);
  el('live-panel').hidden = !session;
  privateChat.setPage(chattingInline ? null : session);
  el('live-command').value = session ? `看共享 ${session.id} 现在这一页怎么样？` : '';
  el('live-expiry').textContent = session
    ? `至 ${new Date(session.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
    : '';
  el('live-mode').textContent = session?.navigating ? '正在转到同一标签页的新页面；旧页面已停止使用，加载后自动续接。'
    : session?.visual && screenshotAllowed
    ? session.imageBlocked ? (screenshotReasons[screenshotBlockReason(session.imageBlockedReason)] ?? '当前画面含受限内容，截图已暂停；只同步可读取的文字。')
      : session.imagePending ? '已同步文字，当前截图还未就绪；页面稳定后会继续采集。'
        : '已开启画面共享：截图用于理解页面，可见文字辅助阅读。画面变化时会更新。'
    : '只同步当前页可见文字。';
  updateButtons();
}

function statusMessage(text, tone = 'neutral') {
  const status = el('status');
  status.textContent = text;
  status.dataset.tone = tone;
}

function updateButtons() {
  for (const id of controls) el(id).disabled = busy;
  for (const id of ['read-view', 'read-once-view', 'read-selection', 'submit']) el(id).disabled ||= !available;
  el('submit').disabled ||= !preview || (!preview.text && !image) || Boolean(captureImage);
  el('capture').disabled ||= !preview || !screenshotAllowed;
  el('capture').hidden = !screenshotAllowed;
  el('sharing-mode').hidden = !available || preparingLive;
  el('live-options').hidden = !preparingLive || Boolean(liveSession);
  el('one-off-preview').hidden = !preview || preparingLive;
  el('live-visual').disabled ||= !screenshotAllowed;
  el('live-start').disabled ||= !available || !preview ||
    (!preview.text.trim() && !(screenshotAllowed && el('live-visual').checked));
  el('live-stop').disabled ||= !liveSession;
  el('live-chat-target-field').hidden = !el('live-chat').checked;
  el('live-chat-target').disabled = busy || !el('live-chat').checked;
  el('live-overlay-toggle').disabled ||= !liveSession || liveSession.navigating;
}

function clearImage() {
  captureImage = undefined;
  image = undefined;
  el('crop').hidden = true;
  el('image-preview').hidden = true;
  el('capture-preview').removeAttribute('src');
  el('chosen-image').removeAttribute('src');
  drag = undefined;
}

function clearPreview() {
  preview = undefined;
  preparingLive = false;
  el('preview').hidden = true;
  el('page-title').textContent = '';
  el('page-url').textContent = '';
  el('page-text').textContent = '';
  el('live-visual').checked = false;
  el('live-chat').checked = false;
  el('live-chat-target').value = 'qq';
  el('live-overlay').checked = false;
  clearImage();
  updateButtons();
}

const share = createShareSession(chrome, { onInvalidate() {
  clearPreview();
  statusMessage('页面已切换，请重新预览。', 'attention');
} });

function showStatus(status) {
  available = status.enabled === true;
  screenshotAllowed = status.screenshotAllowed === true;
  if (!screenshotAllowed) {
    clearImage();
    el('live-visual').checked = false;
  }
  if (!available) clearPreview();
  el('sharing-mode').textContent = screenshotAllowed
    ? '准备后勾选「一起看画面」，角色就能结合截图和可见文字陪你看，无需发送编号。'
    : '陪读目前只同步当前页可见文字。' + errors.SCREENSHOT_DISABLED;
  el('live-visual-help').textContent = screenshotAllowed
    ? '勾选后，当前标签页的截图会用于直接问答和已允许的主动发言。未勾选时只读文字。'
    : errors.SCREENSHOT_DISABLED;
  const active = Number.isInteger(status.count) ? status.count : 0;
  statusMessage(available
    ? active > 0 ? `共享可用，当前有 ${active} 条有效资料。` : '共享可用。'
    : errors.DISABLED, available ? 'success' : 'neutral');
  updateButtons();
}

async function perform(action) {
  if (busy) return;
  busy = true;
  updateButtons();
  try {
    await action();
  } catch (error) {
    if (error.code === 'SHARE_CHANGED') latest = undefined;
    if (['PAGE_CHANGED', 'PAGE_BLOCKED', 'SHARE_CHANGED'].includes(error.code)) clearPreview();
    if (['HOST_UNAVAILABLE', 'bridge-unavailable', 'runtime-unavailable', 'not-paired', 'UNPAIRED', 'DISABLED'].includes(error.code)) {
      available = false;
      clearPreview();
    }
    statusMessage(error.code === 'SCREENSHOT_BLOCKED' && screenshotReasons[screenshotBlockReason(error.reason)] ||
      errors[error.code] || '未能完成此次操作，请刷新共享状态。', 'attention');
  } finally {
    busy = false;
    updateButtons();
  }
}

async function read(mode, forLive = false) {
  clearPreview();
  await refreshStatus();
  if (!available) return;
  preview = await share.read(mode);
  preparingLive = forLive;
  el('page-title').textContent = preview.title || '当前网页';
  el('page-url').textContent = preview.url;
  el('preview-scope').textContent = forLive
    ? '先确认要一起看的标签页。勾选看画面后会自动采集截图；同一网站内跳转会续接，整个过程最多 15 分钟。'
    : '先核对要分享的内容。提交后的预览不会随滚动更新。';
  el('page-text').textContent = preview.text || (forLive || !screenshotAllowed
    ? errors.PAGE_EMPTY : '当前画面没有可共享的文字。可以添加截图，或滚动到有文字的区域后重新预览。');
  el('truncated').hidden = !preview.truncated;
  el('truncated').textContent = forLive ? '可见文字较多，预览只显示其中一部分。' : '内容较长。可选中关心的文字后重新预览。';
  el('preview').hidden = false;
  el('page-title').focus();
  if (forLive && !preview.text) statusMessage(errors.PAGE_EMPTY, 'attention');
  else statusMessage(forLive ? '当前页已准备好，确认后开始陪读。' : '请核对将共享的预览。');
}

function cropEdges() {
  return Object.fromEntries(edgeNames.map(name => [name, el(name).valueAsNumber]));
}

function updateCropFrame() {
  const { left, top, right, bottom } = cropEdges();
  if (![left, top, right, bottom].every(value => Number.isFinite(value) && value >= 0 && value <= 100) ||
      left >= right || top >= bottom) return;
  el('crop-frame').style.inset = `${top}% ${100 - right}% ${100 - bottom}% ${left}%`;
}

function cropPoint(event) {
  const rect = el('crop-stage').getBoundingClientRect();
  const percent = (offset, length) => Math.round(Math.max(0, Math.min(100, offset * 100 / length)));
  return { x: percent(event.clientX - rect.left, rect.width), y: percent(event.clientY - rect.top, rect.height) };
}

for (const name of edgeNames) el(name).addEventListener('input', updateCropFrame);
el('crop-stage').addEventListener('pointerdown', event => {
  event.preventDefault();
  drag = cropPoint(event);
  el('crop-stage').setPointerCapture(event.pointerId);
});
el('crop-stage').addEventListener('pointermove', event => {
  if (!drag) return;
  const point = cropPoint(event);
  el('left').value = Math.min(drag.x, point.x);
  el('right').value = Math.max(drag.x, point.x);
  el('top').value = Math.min(drag.y, point.y);
  el('bottom').value = Math.max(drag.y, point.y);
  updateCropFrame();
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  el('crop-stage').addEventListener(type, () => { drag = undefined; });
}

el('read-view').addEventListener('click', () => perform(() => read('viewport', true)));
el('read-once-view').addEventListener('click', () => perform(() => read('viewport')));
el('read-selection').addEventListener('click', () => perform(() => read('selection')));
el('capture').addEventListener('click', () => perform(async () => {
  const expected = preview;
  clearImage();
  await refreshStatus();
  if (!available || !screenshotAllowed) return;
  const data = await share.capture(expected);
  const candidate = new Image();
  candidate.src = data;
  await candidate.decode();
  if (!preview || preview !== expected) return;
  captureImage = candidate;
  el('capture-preview').src = data;
  for (const [i, name] of edgeNames.entries()) el(name).value = i < 2 ? 0 : 100;
  updateCropFrame();
  el('crop').hidden = false;
  statusMessage('请选择要共享的截图区域。');
}));
el('apply-crop').addEventListener('click', () => perform(async () => {
  const rect = captureImage && pixelCrop(captureImage.naturalWidth, captureImage.naturalHeight, cropEdges());
  if (!rect) throw Object.assign(new Error(), { code: 'BAD_CROP' });
  const canvas = document.createElement('canvas');
  canvas.width = rect.outputWidth;
  canvas.height = rect.outputHeight;
  canvas.getContext('2d', { alpha: false }).drawImage(captureImage, rect.x, rect.y, rect.width, rect.height,
    0, 0, rect.outputWidth, rect.outputHeight);
  for (const quality of [0.86, 0.73, 0.58, 0.4]) {
    const data = canvas.toDataURL('image/jpeg', quality);
    const prefix = 'data:image/jpeg;base64,';
    if (!data.startsWith(prefix) || data.length > prefix.length + MAX_IMAGE_BASE64) continue;
    clearImage();
    image = { mime: 'image/jpeg', data: data.slice(prefix.length) };
    el('chosen-image').src = data;
    el('image-preview').hidden = false;
    statusMessage('请核对将共享的文字和裁剪图。');
    return;
  }
  throw Object.assign(new Error(), { code: 'IMAGE_TOO_LARGE' });
}));
el('cancel-crop').addEventListener('click', () => { clearImage(); updateButtons(); });
el('remove-image').addEventListener('click', () => { clearImage(); updateButtons(); });
el('submit').addEventListener('click', () => perform(async () => {
  const expected = preview;
  const replace = latest?.documentId === expected?.documentId && latest?.href === expected?.href ? latest.id : undefined;
  const receipt = await share.submit(expected, { image, replace });
  if (!/^[0-9a-f]{8}$/.test(receipt.id ?? '')) throw Object.assign(new Error(), { code: 'HOST_UNAVAILABLE' });
  latest = { id: receipt.id, documentId: expected.documentId, href: expected.href };
  el('receipt').hidden = false;
  el('qq-command').value = `看共享 ${receipt.id} 这件怎么样？`;
  el('qq-command').select();
  clearPreview();
  statusMessage('共享成功。编号在资料到期前有效。', 'success');
}));
el('live-start').addEventListener('click', () => perform(async () => {
  const expected = preview;
  if (!preparingLive || expected?.mode !== 'viewport' ||
      (!expected.text.trim() && !(screenshotAllowed && el('live-visual').checked))) return;
  const { documentId, href, url, title, text, viewport } = expected;
  const session = await liveAction('start', {
    preview: { tabId: expected.tab.id, windowId: expected.tab.windowId, documentId, href, url, title, text, viewport },
    visual: screenshotAllowed && el('live-visual').checked, chat: el('live-chat').checked,
    ...(el('live-chat').checked && el('live-chat-target').value==='browser' ? {chatTarget:'browser'} : {}), overlay: el('live-overlay').checked,
  });
  clearPreview();
  showLive(session);
  statusMessage('陪读已开启。同标签、同网站内换页会续接。', 'success');
}));
el('live-overlay-toggle').addEventListener('click', () => perform(async () => {
  if (liveSession) showLive(await liveAction('overlay',{id:liveSession.id,enabled:!liveSession.overlay}));
}));
el('live-stop').addEventListener('click', () => perform(async () => {
  await liveAction('stop');
  showLive(null);
  statusMessage('已结束此页陪读，编号已撤销。', 'success');
}));
el('stop').addEventListener('click', () => perform(async () => {
  // Revoke all snapshots first. The live worker then releases its observer.
  const status = await share.stop();
  await liveAction('stop');
  showLive(null);
  latest = undefined;
  el('receipt').hidden = true;
  el('qq-command').value = '';
  showStatus(status);
  statusMessage('已停止共享，旧编号已撤销。', 'success');
}));
async function refreshStatus() {
  const { status, live, reason } = await liveAction('status');
  showStatus(status);
  showLive(live);
  if (!live && errors[reason]) statusMessage(errors[reason], 'attention');
}
el('status-refresh').addEventListener('click', () => perform(refreshStatus));
el('live-visual').addEventListener('change', updateButtons);
el('live-chat').addEventListener('change', updateButtons);
function onLiveChange(changes, area) {
  if (area === 'session' && Object.hasOwn(changes, LIVE_STATE)) {
    const state = changes[LIVE_STATE].newValue;
    showLive(state ? { id: state.id, expiresAt: state.expiresAt, visual: Boolean(state.visual),
      ...(state.chat && state.chatTarget==='browser' ? {chatTarget:'browser'} : {}),
      overlay:state.overlay === true,overlayVisible:state.overlayVisible === true,navigating:state.navigating === true,
      imagePending: state.visual?.signature === null, imageBlocked: state.visual?.blocked === true } : null);
  }
}
chrome.storage.onChanged.addListener(onLiveChange);
window.addEventListener('pagehide', () => { privateChat.setPage(null); share.close(); }, { once: true });
window.addEventListener('pagehide', () => chrome.storage.onChanged.removeListener(onLiveChange), { once: true });
void perform(refreshStatus);
