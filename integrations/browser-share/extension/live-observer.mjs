// This function runs only in the explicitly selected document's isolated world.
export function observeLiveDocument(id, href, expiresAt, firstVisualRefreshAt, visualPolling = false) {
  const slot = '__dshSocialLivePage';
  globalThis[slot]?.close();
  if (location.href !== href || Date.now() >= expiresAt) return false;

  let timer;
  let deadline;
  let firstVisualRefresh;
  let visualTimer;
  let lastSignal = 0;
  let closed = false;
  function notify(type) {
    void chrome.runtime.sendMessage({ type, id }).catch(() => {});
  }
  function close() {
    if (closed) return;
    closed = true;
    if (globalThis.__galateaPageCompanion?.id === id) globalThis.__galateaPageCompanion.close();
    clearTimeout(timer);
    clearTimeout(deadline);
    clearTimeout(firstVisualRefresh);
    clearTimeout(visualTimer);
    observer.disconnect();
    removeEventListener('scroll', schedule, true);
    removeEventListener('change', schedule, true);
    removeEventListener('resize', schedule);
    removeEventListener('popstate', addressChanged);
    removeEventListener('hashchange', addressChanged);
    removeEventListener('pagehide', navigate);
    document.removeEventListener('visibilitychange', schedule);
    delete globalThis[slot];
  }
  function end() {
    if (closed) return;
    close();
    notify('galatea-live-ended');
  }
  function addressChanged() {
    if (location.href !== href) navigate();
  }
  function navigate() {
    if (closed) return;
    close();
    notify('galatea-live-navigating');
  }
  function schedule() {
    addressChanged();
    if (closed || timer || document.hidden) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (Date.now() >= expiresAt) return end();
      if (location.href !== href) return navigate();
      if (document.hidden) return;
      lastSignal = Date.now();
      notify('galatea-live-changed');
    }, Math.max(350, lastSignal + 2000 - Date.now()));
  }
  const observer = new MutationObserver(records => {
    const owned = globalThis.__galateaOwnedHosts;
    if (owned && records?.length && records.every(record =>
      owned.has(record.target) || record.type === 'childList' &&
      [...record.addedNodes,...record.removedNodes].every(node => owned.has(node)))) return;
    schedule();
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['aria-selected', 'aria-checked', 'aria-pressed', 'aria-hidden', 'class', 'style', 'hidden', 'inert'],
  });
  addEventListener('scroll', schedule, { passive: true, capture: true });
  addEventListener('change', schedule, true);
  addEventListener('resize', schedule, { passive: true });
  addEventListener('popstate', addressChanged);
  addEventListener('hashchange', addressChanged);
  addEventListener('pagehide', navigate, { once: true });
  document.addEventListener('visibilitychange', schedule);
  deadline = setTimeout(end, expiresAt - Date.now());
  if (Number.isFinite(firstVisualRefreshAt) && firstVisualRefreshAt < expiresAt) {
    firstVisualRefresh = setTimeout(schedule, Math.max(0, firstVisualRefreshAt - Date.now()));
  }
  function pollVisual() {
    if (closed) return;
    if (Date.now() >= expiresAt) return end();
    if (location.href !== href) return navigate();
    if (!document.hidden) schedule();
    visualTimer = setTimeout(pollVisual, 30_000);
  }
  if (visualPolling) visualTimer = setTimeout(pollVisual, 30_000);
  globalThis[slot] = { id, close };
  schedule();
  return true;
}

export function stopObservingLiveDocument(id) {
  const observer = globalThis.__dshSocialLivePage;
  if (observer?.id === id) observer.close();
}
