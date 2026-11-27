import { activePublicTab, inspectVisiblePage, sameTab, sendNative, shareError, screenshotBlockReason } from './session.mjs';
import { observeLiveDocument, stopObservingLiveDocument } from './live-observer.mjs';
import { MIN_CAPTURE_MS, VISUAL_CONFIRM_MS, prepareLiveImage, visualDue, visualSample } from './live-visual.mjs';
import { liveViewMatches } from './live-capture-scope.mjs';
import { safePageUrl } from './capture.mjs';
import { applyCompanionOverlay, captureWithoutCompanion } from './companion-overlay.mjs';

export const LIVE_STATE = 'galateaLivePage';
export const LIVE_NOTICE = 'galateaLiveNotice';
export const LIVE_ART = 'galateaLiveArtwork';
const png = value => typeof value === 'string' && value.length <= 175000 && value.startsWith('iVBORw0KGgo') ? value : null;
const clipPng = value => typeof value === 'string' && value.length<=349528 && value.startsWith('iVBORw0KGgo') ? value : null;
function optionalPoses(art) {
  if (art?.idlePlay) return [art.wryGlints ?? null,art.idlePlay,...(art.idlePlayAlt?[art.idlePlayAlt]:[])];
  return art?.wryGlints ? [art.wryGlints] : [];
}
function cachedWryGlints(expressions,glints) {
  return png(expressions) && typeof glints==='string' && glints.length<=10924 ? png(glints) : null;
}
const LIVE_ID = /^[a-f0-9]{8}$/;
const MAX_DURATION = 15 * 60_000;
const PANEL_OP = new Map([['galatea-live-panel-submit','panel-submit'],['galatea-live-panel-poll','panel-poll'],['galatea-live-panel-ack','panel-ack'],
  ['galatea-live-panel-history','frame-history'],['galatea-live-panel-avatars','panel-avatars']]);
const FRAME_OP = new Map([['galatea-frame-open','frame-open'],['galatea-frame-history','frame-history']]);
const TURN_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// Executed in the isolated world. The host page never receives any chat text.
export function hasPanelDocument(id) {
  return !document.hidden && globalThis.__dshSocialLivePage?.id === id;
}
// Only this isolated-world closure and its own extension frame have the mount
// capability. A website can embed the public shell but cannot open the private chat.
export function inlineFrameState(id, cap) {
  if (document.hidden || globalThis.__dshSocialLivePage?.id !== id) return 'gone';
  const overlay = globalThis.__galateaPageCompanion;
  if (overlay?.id !== id || !overlay.frameAuthorized?.(cap, true)) return 'gone';
  return overlay.frameAuthorized(cap) ? 'visible' : 'obscured';
}
export function hasOpenInlineFrame(id) {
  const overlay = globalThis.__galateaPageCompanion;
  return overlay?.id === id && overlay.frameOpen?.() === true;
}
export function upgradeCompanionPortrait(id,image,wave,expressions,wryGlints,idlePlay,idlePlayAlt) {
  const overlay=globalThis.__galateaPageCompanion;
  if (document.hidden || globalThis.__dshSocialLivePage?.id!==id || overlay?.id!==id) return false;
  return overlay.upgradePortrait?.(image,wave,expressions,wryGlints,idlePlay,idlePlayAlt) ?? false;
}
const HASH = /^[a-f0-9]{64}$/;
const pageOf = ({ url, title, text }) => ({ url, title, text });
const keyOf = page => JSON.stringify(pageOf(page));
async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}
const validReceipt = (receipt, now) => LIVE_ID.test(receipt.id ?? '') &&
  Number.isSafeInteger(receipt.revision) && receipt.revision >= 1 &&
  Number.isSafeInteger(receipt.expiresAt) && receipt.expiresAt > now && receipt.expiresAt <= now + MAX_DURATION;
const validVisual = value => value && (value.signature === null || HASH.test(value.signature ?? '')) &&
  HASH.test(value.textHash ?? '') &&
  [value.sampledAt, value.x, value.y].every(Number.isFinite) && Number.isInteger(value.same) &&
  (value.confirmedAt === undefined || Number.isFinite(value.confirmedAt)) &&
  value.same >= 0 && value.same <= 3;
const validLease = value => value && LIVE_ID.test(value.id ?? '') && Number.isSafeInteger(value.expiresAt) &&
  Number.isSafeInteger(value.revision) && value.revision >= 1 && Number.isInteger(value.tabId) &&
  Number.isInteger(value.windowId) && typeof value.documentId === 'string' && value.documentId &&
  HASH.test(value.hrefHash ?? '') && HASH.test(value.pageHash ?? '') &&
  (value.originHash === undefined || HASH.test(value.originHash)) &&
  (value.chat === undefined || typeof value.chat === 'boolean') &&
  (value.navigating === undefined || value.navigating === true) &&
  (value.visual === undefined || validVisual(value.visual));

export function createLiveShare(api, { now = Date.now, prepareImage = prepareLiveImage } = {}) {
  let tail = Promise.resolve();
  let tracked;
  let generation = 0;
  let navigation;
  let portrait;
  const queuedChanges = new Set();

  function enqueue(action) {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  }
  async function badge(active) {
    try {
      await api.action.setBadgeBackgroundColor({ color: '#245eab' });
      await api.action.setBadgeText({ text: active ? '读' : '' });
    } catch { /* Badge state is presentation only. */ }
  }
  async function save(lease) {
    if (lease) await api.storage.session.set({ [LIVE_STATE]: lease });
    else await api.storage.session.remove(LIVE_STATE);
    if (!lease?.overlay || lease.navigating) {
      portrait = undefined;
      await api.storage.session.remove(LIVE_ART);
    } else if (portrait?.id===lease.id && !portrait.stored) {
      const {id,expiresAt,image,wave,expressions,wryGlints,idlePlay,idlePlayAlt}=portrait;
      // The optional private appearance must not invalidate a perfectly good
      // page if an older browser has little session-storage space left.
      await api.storage.session.set({[LIVE_ART]:{id,expiresAt,documentId:lease.documentId,image,wave,expressions,
        ...(wryGlints?{wryGlints}:{}),...(idlePlay?{idlePlay}:{}),...(idlePlayAlt?{idlePlayAlt}:{})}}).catch(()=>{});
      portrait.stored=true;
    }
    tracked = lease;
    await badge(Boolean(lease));
  }
  async function lease() {
    const value = (await api.storage.session.get(LIVE_STATE))[LIVE_STATE];
    if (!validLease(value) || value.expiresAt <= now()) {
      if (value) await save(null);
      else tracked = undefined;
      return null;
    }
    tracked = value;
    if (value.overlay && !value.navigating && portrait?.id!==value.id) {
      const cached=(await api.storage.session.get(LIVE_ART))[LIVE_ART];
      portrait=cached?.id===value.id && cached.documentId===value.documentId && cached.expiresAt===value.expiresAt
        ? {id:value.id,expiresAt:value.expiresAt,image:png(cached.image),wave:png(cached.wave),expressions:png(cached.expressions),
          wryGlints:cachedWryGlints(cached.expressions,cached.wryGlints),idlePlay:clipPng(cached.idlePlay),idlePlayAlt:clipPng(cached.idlePlayAlt),stored:true} : undefined;
    }
    return value;
  }
  async function inject(target, func, args) {
    const rows = await api.scripting.executeScript({
      target: { tabId: target.tabId, documentIds: [target.documentId] }, world: 'ISOLATED', func, args,
    });
    const [row] = rows ?? [];
    if (rows?.length !== 1 || row?.frameId !== 0 || row.documentId !== target.documentId) throw shareError('PAGE_CHANGED');
    return row.result;
  }
  async function detach(target) {
    await Promise.all([
      save(null),
      inject(target, stopObservingLiveDocument, [target.id]).catch(() => {}),
    ]);
  }
  function withdrawCompanion(target) {
    // Stop may arrive while captureVisibleTab is pending. Remove the old
    // document's UI immediately; the normal queue still revokes the native lease.
    if (target?.overlay && LIVE_ID.test(target.id ?? ''))
      void inject(target, stopObservingLiveDocument,[target.id]).catch(() => {});
  }
  function takePortrait(target,receipt) {
    portrait = {id:target.id,expiresAt:target.expiresAt,image:png(receipt.overlayPortrait),wave:png(receipt.overlayWave),expressions:png(receipt.overlayExpressions),
      wryGlints:cachedWryGlints(receipt.overlayExpressions,receipt.overlayWryGlints),idlePlay:clipPng(receipt.overlayIdlePlay),idlePlayAlt:clipPng(receipt.overlayIdlePlayAlt)};
  }
  async function prepareIdle(target) {
    if (!target.overlay || !portrait?.image || !portrait.idlePlay) return;
    await api.scripting.executeScript({target:{tabId:target.tabId,documentIds:[target.documentId]},
      world:'ISOLATED',files:['companion-idle.js']}).catch(()=>{});
  }
  async function showCompanion(target, href, receipt) {
    if (receipt && target.overlay) takePortrait(target,receipt);
    const image = portrait?.id === target.id ? portrait.image : undefined;
    try {
      if (image) await prepareIdle(target);
      return await inject(target, applyCompanionOverlay, [target.id,href,target.expiresAt,Boolean(target.overlay),image ?? null,image ? portrait.wave : null,image ? portrait.expressions : null,...optionalPoses(image && portrait)]);
    } catch { return false; }
  }
  async function notice(code) {
    if (code) await api.storage.session.set({ [LIVE_NOTICE]: code });
    else await api.storage.session.remove(LIVE_NOTICE);
  }
  async function retire(target) {
    const [revocation, cleanup] = await Promise.allSettled([
      sendNative(api, { op: 'live-stop', id: target.id }),
      detach(target),
    ]);
    if (revocation.status === 'rejected' && revocation.reason.code !== 'SHARE_CHANGED') throw revocation.reason;
    if (cleanup.status === 'rejected') throw cleanup.reason;
  }
  // Keep the chosen tab active in its own browser window. Switching to the QQ
  // app does not change the attached tab and should not revoke its lease.
  async function currentTab(target) {
    let tab;
    try { tab = await api.tabs.get(target.tabId); }
    catch { throw shareError('PAGE_CHANGED'); }
    if (!tab?.active || tab.id !== target.tabId || tab.windowId !== target.windowId ||
        tab.status === 'loading' || tab.pendingUrl || typeof tab.url !== 'string' ||
        await digest(tab.url) !== target.hrefHash) throw shareError('PAGE_CHANGED');
    return tab;
  }
  async function captureImage(target, view, marker) {
    const stillCurrent = () => marker === generation &&
      (target.expiresAt === undefined || now() < target.expiresAt);
    const inspect = async () => {
      if (!stillCurrent()) throw shareError('PAGE_CHANGED');
      const tab = await currentTab(target);
      const verified = await inspectVisiblePage(api, tab, 'viewport', target.documentId, true);
      if (!stillCurrent()) throw shareError('PAGE_CHANGED');
      return liveViewMatches(view, verified, { visual: true });
    };
    // A moving viewport can spoil a frame without invalidating the selected document.
    if (!await inspect()) return null;
    let data;
    try {
      data = await captureWithoutCompanion(api,target.tabId,target.documentId, async () => {
        if (!await inspect()) return null;
        return api.tabs.captureVisibleTab(target.windowId, { format:'jpeg', quality:76 });
      });
    }
    catch { throw shareError('CAPTURE_UNAVAILABLE'); }
    if (!data) return null;
    if (!await inspect()) return null;
    const result = await prepareImage(data);
    await currentTab(target);
    if (!stillCurrent()) throw shareError('PAGE_CHANGED');
    return result;
  }
  async function start(preview, { visual, chat, chatTarget, overlay }) {
    if (await lease()) throw shareError('LIVE_ALREADY_ACTIVE');
    const tab = await activePublicTab(api);
    if (!preview || tab.id !== preview.tabId || tab.windowId !== preview.windowId || tab.url !== preview.href ||
        typeof preview.documentId !== 'string' || !preview.documentId) throw shareError('PAGE_CHANGED');
    const marker = generation;
    tracked = { tabId: tab.id, windowId: tab.windowId };
    const view = await inspectVisiblePage(api, tab, 'viewport', preview.documentId);
    if (!liveViewMatches(view, preview, { visual }) ||
        !sameTab(tab, await activePublicTab(api)) || marker !== generation) throw shareError('PAGE_CHANGED');
    if (!view.text.trim() && !visual) throw shareError('PAGE_EMPTY');

    const hrefHash = await digest(view.href);
    const pageHash = await digest(keyOf(view));
    const originHash = await digest(new URL(view.href).origin);
    if (marker !== generation) throw shareError('PAGE_CHANGED');
    const binding = { tabId: tab.id, windowId: tab.windowId, documentId: view.documentId, hrefHash, pageHash, originHash, chat: chat === true,
      ...(chat === true && chatTarget === 'browser' ? {chatTarget:'browser'} : {}),
      ...(overlay ? {overlay:true} : {}) };
    let image, sampled;
    if (visual) {
      const status = await sendNative(api, { op: 'status' });
      if (!status.screenshotAllowed) throw shareError('SCREENSHOT_DISABLED');
      const capture = await captureImage(binding, view, marker);
      image = capture?.image;
      sampled = { ...visualSample({ now: now(), viewport: view.viewport, signature: capture?.signature ?? null }),
        ...(image ? { confirmedAt: now() } : {}), textHash: pageHash };
    }
    if (!view.text.trim() && !image) throw shareError('CAPTURE_UNAVAILABLE');
    if (marker !== generation) throw shareError('PAGE_CHANGED');
    const receipt = await sendNative(api, { op: 'live-start',
      page: { ...pageOf(view), ...(image ? { image } : {}) },
      ...(visual ? { visual: true } : {}), ...(chat ? { chat: true } : {}),
      ...(chat && chatTarget === 'browser' ? {chatTarget:'browser'} : {}), ...(overlay ? {overlay:true} : {}),
    });
    const target = { ...binding,
      ...(sampled ? { visual: sampled } : {}),
      id: receipt.id, revision: receipt.revision, expiresAt: receipt.expiresAt };
    try {
      if (!validReceipt(receipt, now())) throw shareError('HOST_UNAVAILABLE');
      if (marker !== generation) throw shareError('PAGE_CHANGED');
      await currentTab(target);
      const firstVisualRefreshAt = sampled?.signature === null ? sampled.sampledAt + MIN_CAPTURE_MS : null;
      if (!await inject(target, observeLiveDocument, [target.id, view.href, target.expiresAt, firstVisualRefreshAt, Boolean(sampled)])) throw shareError('PAGE_CHANGED');
      if (target.overlay) target.overlayVisible = await showCompanion(target,view.href,receipt);
      if (marker !== generation) throw shareError('PAGE_CHANGED');
      await save(target);
      await notice(null);
      if (marker !== generation) throw shareError('PAGE_CHANGED');
      return publicLease(target,true);
    } catch (error) {
      if (LIVE_ID.test(target.id ?? '')) await retire(target).catch(() => {});
      throw error;
    }
  }
  async function refresh(target) {
    if (target.navigating || navigation?.id === target.id) return;
    const marker = generation;
    try {
      const tab = await currentTab(target);
      let view, blocked = false, blockedReason;
      try { view = await inspectVisiblePage(api, tab, 'viewport', target.documentId, Boolean(target.visual)); }
      catch (error) {
        if (error.code !== 'SCREENSHOT_BLOCKED') throw error;
        blocked = true;
        blockedReason = screenshotBlockReason(error.reason);
        view = await inspectVisiblePage(api, tab, 'viewport', target.documentId);
      }
      const pageHash = await digest(keyOf(view));
      await currentTab(target);
      if (marker !== generation || target.expiresAt <= now()) throw shareError('PAGE_CHANGED');
      let sampled = target.visual, image;
      if (sampled && blocked && !sampled.blocked) {
        sampled = { ...sampled, same: 0, blocked: true, ...(blockedReason ? { blockedReason } : {}) };
        image = null;
      } else if (sampled && !blocked && visualDue(sampled, view.viewport, sampled.textHash !== pageHash, now())) {
        const status = await sendNative(api, { op: 'status' });
        if (!status.screenshotAllowed || !matchingLease(target, status)) throw shareError('SHARE_CHANGED');
        const capture = await captureImage(target, view, marker);
        if (capture) {
          const next = visualSample({ now: now(), viewport: view.viewport, signature: capture.signature,
            previous: sampled, textChanged: sampled.blocked || sampled.textHash !== pageHash });
          const confirming = !Number.isFinite(sampled.confirmedAt) || now() - sampled.confirmedAt >= VISUAL_CONFIRM_MS;
          if (!next.same || confirming) image = capture.image;
          sampled = { ...next, confirmedAt: image ? now() : sampled.confirmedAt, textHash: pageHash };
        } else {
          sampled = { ...sampled, sampledAt: now() };
        }
      }
      if (marker !== generation || target.expiresAt <= now()) throw shareError('PAGE_CHANGED');
      if (pageHash === target.pageHash && image === undefined) {
        if (sampled !== target.visual) await save({ ...target, visual: sampled });
        return;
      }

      // A late opt-in can obtain the installed art on the next real page
      // update. No artificial update, extra capture or broad status lookup.
      const needsArt = target.overlay && portrait?.id!==target.id;
      const receipt = await sendNative(api, {
        op: 'live-update', id: target.id, revision: target.revision,
        ...(needsArt ? {overlay:true} : {}),
        page: { ...pageOf(view), ...(image !== undefined ? { image } : {}) },
      });
      const expectedRevision = receipt.revision === target.revision + 1 ||
        Boolean(image && pageHash === target.pageHash && receipt.revision === target.revision);
      if (!validReceipt(receipt, now()) || receipt.id !== target.id || receipt.expiresAt !== target.expiresAt ||
          !expectedRevision || marker !== generation) throw shareError('SHARE_CHANGED');
      if (needsArt) {
        takePortrait(target,receipt);
        if (portrait.image) {
          await prepareIdle(target);
          await inject(target,upgradeCompanionPortrait,[target.id,portrait.image,portrait.wave,portrait.expressions,...optionalPoses(portrait)]).catch(()=>false);
        }
      }
      if (marker !== generation || target.expiresAt<=now()) throw shareError('PAGE_CHANGED');
      await save({ ...target, pageHash, revision: receipt.revision, ...(sampled ? { visual: sampled } : {}) });
    } catch {
      if (navigation?.id === target.id) return;
      await retire(target);
    }
  }
  function pauseNavigation(target) {
    if (!validLease(target) || target.expiresAt <= now() || navigation?.id === target.id || target.navigating) return;
    generation++;
    withdrawCompanion(target);
    // Send revocation immediately, even if a screenshot is still being encoded.
    const pending = { id: target.id, generation, work: sendNative(api, { op: 'live-suspend', id: target.id }) };
    pending.work.catch(() => {});
    navigation = pending;
  }
  async function resumeNavigation(target) {
    const marker = generation;
    let next;
    try {
      const tab = await api.tabs.get(target.tabId);
      if (!tab?.active || tab.windowId !== target.windowId || tab.status === 'loading' || tab.pendingUrl) return;
      if (!safePageUrl(tab.url)) throw shareError('PAGE_BLOCKED');
      if (!target.originHash || await digest(new URL(tab.url).origin) !== target.originHash) throw shareError('PAGE_REAUTHORIZE');
      if (target.expiresAt <= now() || marker !== generation) throw shareError('PAGE_CHANGED');
      const view = await inspectVisiblePage(api, tab, 'viewport');
      const binding = { ...target, documentId: view.documentId, hrefHash: await digest(view.href), pageHash: await digest(keyOf(view)) };
      delete binding.navigating;
      delete binding.displayedTurns;
      await currentTab(binding);
      let image, sampled;
      if (target.visual) {
        const status = await sendNative(api, { op: 'status' });
        if (!status.screenshotAllowed) throw shareError('SCREENSHOT_DISABLED');
        const capture = await captureImage(binding, view, marker);
        image = capture?.image;
        sampled = { ...visualSample({ now: now(), viewport: view.viewport, signature: capture?.signature ?? null }),
          ...(image ? { confirmedAt: now() } : {}), textHash: binding.pageHash };
      }
      if (!view.text.trim() && !image) throw shareError('CAPTURE_UNAVAILABLE');
      if (marker !== generation || target.expiresAt <= now()) throw shareError('PAGE_CHANGED');
      const receipt = await sendNative(api, { op: 'live-navigate', id: target.id,
        page: { ...pageOf(view), ...(image ? { image } : {}) }, ...(target.overlay ? {overlay:true} : {}) });
      next = { ...binding, ...(sampled ? { visual: sampled } : {}), id: receipt.id, revision: receipt.revision, expiresAt: receipt.expiresAt };
      if (!validReceipt(receipt, now()) || receipt.id === target.id || receipt.revision !== 1 ||
          receipt.expiresAt !== target.expiresAt || marker !== generation) throw shareError('SHARE_CHANGED');
      await currentTab(next);
      const first = sampled?.signature === null ? sampled.sampledAt + MIN_CAPTURE_MS : null;
      if (!await inject(next, observeLiveDocument, [next.id, view.href, next.expiresAt, first, Boolean(sampled)]) ||
          marker !== generation) throw shareError('PAGE_CHANGED');
      if (next.overlay) next.overlayVisible = await showCompanion(next,view.href,receipt);
      if (marker !== generation) throw shareError('PAGE_CHANGED');
      await save(next);
      if (marker !== generation) throw shareError('PAGE_CHANGED');
      navigation = undefined;
      await notice(null);
    } catch (error) {
      await retire(next?.id && LIVE_ID.test(next.id) ? next : target).catch(() => {});
      navigation = undefined;
      await notice(['PAGE_REAUTHORIZE', 'PAGE_UNAVAILABLE', 'PAGE_BLOCKED', 'SCREENSHOT_BLOCKED'].includes(error.code)
        ? error.code : 'PAGE_RESUME_FAILED');
    }
  }
  function navigate(tabId, begin = true, expectedId = tracked?.id) {
    if (begin && tracked?.tabId === tabId && (!expectedId || tracked.id === expectedId)) {
      if (!validLease(tracked)) generation++;
      else pauseNavigation(tracked);
    }
    return enqueue(async () => {
      let target = await lease();
      if (!target || target.tabId !== tabId || expectedId && target.id !== expectedId) return;
      if (!target.navigating) {
        if (!begin && navigation?.id !== target.id) {
          // A service worker may wake only for completion. Confirm that the
          // saved document is still the one displayed before keeping its data.
          try {
            const tab = await currentTab(target);
            const view = await inspectVisiblePage(api, tab, 'viewport');
            if (view.documentId === target.documentId) return;
          } catch { /* Lost/replaced document must first revoke the old page. */ }
        }
        pauseNavigation(target);
        const pending = navigation;
        if (!pending || pending.id !== target.id) return;
        try {
          const receipt = await pending.work;
          if (receipt.expiresAt !== target.expiresAt || receipt.id !== target.id) throw shareError('SHARE_CHANGED');
          await inject(target, stopObservingLiveDocument, [target.id]).catch(() => {});
          target = { ...target, navigating: true };
          await save(target);
          if (pending.generation !== generation) throw shareError('PAGE_CHANGED');
        } catch {
          await retire(target).catch(() => {});
          navigation = undefined;
          await notice('PAGE_RESUME_FAILED');
          return;
        }
      }
      await resumeNavigation(target);
    });
  }
  function signal(message, sender) {
    if (!LIVE_ID.test(message.id ?? '') || sender?.frameId !== 0 ||
        typeof sender.documentId !== 'string' || !Number.isInteger(sender.tab?.id)) return undefined;
    const key = sender.tab.id + ':' + sender.documentId + ':' + message.id;
    const changed = message.type === 'galatea-live-changed';
    if (message.type === 'galatea-live-navigating') {
      if (tracked?.id === message.id && tracked.tabId === sender.tab.id && tracked.documentId === sender.documentId &&
          tracked.windowId === sender.tab.windowId) return navigate(tracked.tabId, true, message.id);
      return enqueue(async () => {
        const target = await lease();
        if (target?.id === message.id && target.tabId === sender.tab.id && target.documentId === sender.documentId &&
            target.windowId === sender.tab.windowId) {
          // Do not await a task queued behind this one.
          void navigate(target.tabId, true, message.id).catch(() => {});
        }
      });
    }
    if (changed && queuedChanges.has(key)) return undefined;
    if (changed) queuedChanges.add(key);
    if (!changed && tracked?.id === message.id && tracked?.documentId === sender.documentId &&
        tracked?.tabId === sender.tab.id) generation++;
    return enqueue(async () => {
      queuedChanges.delete(key);
      const target = await lease();
      if (!target || target.id !== message.id || target.tabId !== sender.tab.id ||
          target.windowId !== sender.tab.windowId || target.documentId !== sender.documentId) return;
      if (changed) await refresh(target);
      else await retire(target);
    });
  }
  function invalidate(matches) {
    if (tracked && matches(tracked)) { generation++; withdrawCompanion(tracked); }
    void enqueue(async () => {
      const target = await lease();
      if (target && matches(target)) { await retire(target); navigation = undefined; }
    }).catch(() => {});
  }
  const listeners = [
    [api.tabs.onActivated, ({ windowId, tabId }) => invalidate(target => target.windowId === windowId && target.tabId !== tabId)],
    [api.tabs.onUpdated, (id, change) => {
      if (change.status === 'loading' || change.status === 'complete' || change.url !== undefined) {
        void navigate(id, change.status !== 'complete' || change.url !== undefined).catch(() => {});
      }
    }],
    [api.tabs.onRemoved, id => invalidate(target => target.tabId === id)],
    [api.tabs.onReplaced, (_added, removed) => invalidate(target => target.tabId === removed)],
    [api.tabs.onDetached, id => invalidate(target => target.tabId === id)],
    [api.windows?.onFocusChanged, id => {
      if (id >= 0) invalidate(target => target.windowId !== id);
    }],
  ];
  for (const [event, callback] of listeners) event?.addListener(callback);

  function matchingLease(target, status) {
    return status.live?.expiresAt === target.expiresAt && status.live.revision === target.revision;
  }
  async function panelAction(message, op, frame) {
    const marker = generation;
    const target = await lease();
    if (!target || target.id !== message.id || target.navigating) throw shareError('SHARE_CHANGED');
    const {requestId, text} = message;
    if ((requestId !== undefined || ['panel-submit','panel-ack'].includes(op)) &&
        (typeof requestId !== 'string' || !TURN_ID.test(requestId)) ||
        op === 'panel-submit' && (typeof text !== 'string' || !text.trim() || text.length > 600)) throw shareError('BAD_REQUEST');
    if (frame && (!target.overlay || frame.tab.id !== target.tabId || frame.tab.windowId !== target.windowId ||
        !TURN_ID.test(message.cap ?? ''))) throw shareError('PAGE_CHANGED');
    async function check() {
      const tab = await activePublicTab(api);
      if (tab.id !== target.tabId || tab.windowId !== target.windowId || await digest(tab.url) !== target.hrefHash ||
          !await inject(target,hasPanelDocument,[target.id]).catch(() => false) || navigation?.id === target.id ||
          marker !== generation || target.expiresAt <= now()) throw shareError('PAGE_CHANGED');
      if (frame) {
        const state = await inject(target,inlineFrameState,[target.id,message.cap]).catch(() => 'gone');
        if (!['visible','obscured'].includes(state) || marker !== generation) throw shareError('PAGE_CHANGED');
        if (state === 'obscured' && op === 'panel-ack') throw shareError('FRAME_OBSCURED');
      } else if (target.overlay && await inject(target,hasOpenInlineFrame,[target.id])) {
        throw shareError('FRAME_IN_USE');
      }
    }
    await check();
    if (op === 'frame-open') return publicLease(target);
    if (op === 'panel-avatars') {
      const {portraits} = await sendNative(api,{op,id:target.id});
      await check();
      const safe={};
      for (const who of ['owner','role']) {
        const image=portraits?.[who];
        if (typeof image==='string' && image.length<=175000 &&
            /^data:image\/(?:jpeg;base64,\/9j\/|png;base64,iVBORw0KGgo)[A-Za-z0-9+/]*={0,2}$/.test(image)) safe[who]=image;
      }
      return safe;
    }
    if (op === 'frame-history') {
      // Store only receipt IDs, then ask the original broker to validate each
      // displayed turn again. No second chat database, generation or delivery.
      const ids = (target.displayedTurns ?? []).filter(value=>TURN_ID.test(value)).slice(-6);
      const rows = await Promise.all(ids.map(async requestId => {
        try {
          const {turn} = await sendNative(api,{op:'panel-poll',id:target.id,requestId});
          return turn?.requestId === requestId && turn?.state === 'displayed' ? turn : null;
        } catch(error) { if (error.code==='SHARE_CHANGED') return null; throw error; }
      }));
      await check();
      return rows.filter(Boolean);
    }
    const result = await sendNative(api,{op,id:target.id,...(requestId ? {requestId} : {}),...(op==='panel-submit'?{text}: {})});
    await check();
    if (result.turn?.state === 'displayed' && TURN_ID.test(result.turn.requestId) &&
        !target.displayedTurns?.includes(result.turn.requestId)) {
      const next = {...target,displayedTurns:[...(target.displayedTurns ?? []).slice(-5),result.turn.requestId]};
      await api.storage.session.set({[LIVE_STATE]:next});
      tracked = next;
      await check();
    }
    return result.turn;
  }
  function publicLease(target,withPortrait=false) {
    return { id: target.id, revision: target.revision, expiresAt: target.expiresAt,
      ...(target.chat && target.chatTarget==='browser' ? {chatTarget:'browser'} : {}),
      ...(target.overlay ? {overlay:true, overlayVisible:target.overlayVisible === true && !target.navigating} : {}),
      ...(withPortrait && target.overlay && !target.navigating && portrait?.id === target.id && portrait.image ? {overlayPortrait:portrait.image} : {}),
      ...(target.visual ? { visual: true } : {}),
      ...(target.navigating ? { navigating: true } : {}),
      ...(target.visual?.blocked ? { imageBlocked: true } : {}),
      ...(target.visual?.blocked && screenshotBlockReason(target.visual.blockedReason) ?
        { imageBlockedReason: screenshotBlockReason(target.visual.blockedReason) } : {}),
      ...(target.visual?.signature === null ? { imagePending: true } : {}) };
  }

  async function toggleCompanion(target,enabled) {
    const marker = generation;
    const tab = await currentTab(target);
    const status = await sendNative(api,{op:'status'});
    if (!matchingLease(target,status)) { await detach(target); throw shareError('SHARE_CHANGED'); }
    if (marker !== generation || now() >= target.expiresAt) throw shareError('PAGE_CHANGED');
    const next = {...target,overlay:enabled};
    next.overlayVisible = await showCompanion(next,tab.url);
    if (marker !== generation || now() >= target.expiresAt) throw shareError('PAGE_CHANGED');
    await save(next);
    return next;
  }
  return {
    message(message, sender) {
      if (sender?.id !== api.runtime.id || !message || typeof message.type !== 'string') return undefined;
      if (['galatea-live-changed', 'galatea-live-ended', 'galatea-live-navigating'].includes(message.type)) return signal(message, sender);
      if (message.type === 'galatea-companion-panel' || message.type === 'galatea-companion-command') return enqueue(async () => {
        const target = await lease(), marker = generation;
        if (!target?.overlay || target.navigating || target.id !== message.id || sender.frameId !== 0 ||
            sender.tab?.id !== target.tabId || sender.tab.windowId !== target.windowId ||
            sender.documentId !== target.documentId) return false;
        await currentTab(target);
        if (generation !== marker || now() >= target.expiresAt) return false;
        if (message.type === 'galatea-companion-command') {
          if (message.command==='hide') { await toggleCompanion(target,false); return true; }
          if (message.command!=='stop') return false;
          generation++;
          withdrawCompanion(target);
          await retire(target); navigation=undefined; await notice(null); return true;
        }
        if (typeof api.action.openPopup !== 'function') return false;
        try { await api.action.openPopup({windowId:target.windowId}); return true; } catch { return false; }
      });
      if (sender.tab && sender.frameId > 0 && typeof sender.documentId === 'string' &&
          sender.url === api.runtime.getURL('companion-chat.html') &&
          (!sender.origin || sender.origin === new URL(sender.url).origin)) {
        const op = PANEL_OP.get(message.type) ?? FRAME_OP.get(message.type);
        if (op==='panel-avatars') return panelAction(message,op,sender);
        if (op) return enqueue(() => panelAction(message,op,sender));
        return undefined;
      }
      if (sender.tab || sender.url !== api.runtime.getURL('popup.html')) return undefined;
      if (PANEL_OP.get(message.type)==='panel-avatars') return panelAction(message,'panel-avatars');
      if (PANEL_OP.has(message.type)) return enqueue(() => panelAction(message,PANEL_OP.get(message.type)));
      if (message.type === 'galatea-live-start') return enqueue(() => start(message.preview,
        { visual: message.visual === true, chat: message.chat === true, chatTarget:message.chatTarget, overlay:message.overlay === true }));
      if (message.type === 'galatea-live-overlay') return enqueue(async () => {
        const target = await lease();
        if (!target || target.navigating || message.id !== target.id || typeof message.enabled !== 'boolean')
          throw shareError('SHARE_CHANGED');
        const next = await toggleCompanion(target,message.enabled);
        return publicLease(next,true);
      });
      if (message.type === 'galatea-live-stop') {
        generation++;
        withdrawCompanion(tracked);
        return enqueue(async () => { const target = await lease(); if (target) await retire(target); navigation = undefined; await notice(null); });
      }
      if (message.type === 'galatea-live-status') return enqueue(async () => {
        const target = await lease();
        const status = await sendNative(api, { op: 'status' });
        const match = target && matchingLease(target, status);
        if (target && !match) await detach(target);
        const live = match ? publicLease(target,true) : null;
        if (live?.overlay && !target.navigating) {
          live.inlineChatOpen = await inject(target,hasOpenInlineFrame,[target.id]).catch(()=>false);
        }
        const reason = (await api.storage.session.get(LIVE_NOTICE))[LIVE_NOTICE];
        return { status, live, ...(typeof reason === 'string' ? { reason } : {}) };
      });
      return undefined;
    },
    idle: () => tail,
  };
}
