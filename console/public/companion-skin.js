// This view only receives display states. The guide owns questions, focus and actions.
(() => {
  const states = new Set(['idle', 'listening', 'searching', 'answering', 'unavailable']);
  const head = [
    '<span class="skin-book">',
    '<span class="skin-pages"></span><span class="skin-ribbon"></span>',
    '<span class="skin-face"><span class="skin-gaze"><b></b><b></b></span>',
    '<span class="skin-mouth"></span></span>',
    '<span class="skin-loupe"></span></span>',
  ].join('');

  function mount(root) {
    const faces = Array.from(root.querySelectorAll('.guide-mascot'));
    const panel = root.querySelector('#companion-guide-panel');
    if (!panel || faces.length !== 2 ||
        getComputedStyle(root).getPropertyValue('--companion-skin-ready').trim() !== '1') return null;

    // Leave the small original bookmark in place underneath the optional skin.
    for (const face of faces) face.insertAdjacentHTML('beforeend', head);
    root.dataset.skinMode = 'book';
    root.dataset.skinState = 'idle';
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const canTrack = !!(media?.addEventListener && window.PointerEvent &&
      window.requestAnimationFrame && window.cancelAnimationFrame);
    let enabled = false;
    let activeFace = null;
    let bounds = null;
    let measureAfter = 0;
    let frame = 0;
    let privateSkin = null;
    let targetX = 0, targetY = 0, paintedX = 0, paintedY = 0;

    function reset() {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      if (activeFace) {
        activeFace.style.removeProperty('--gaze-x');
        activeFace.style.removeProperty('--gaze-y');
      }
      targetX = targetY = paintedX = paintedY = 0;
      bounds = null;
    }

    function paint() {
      frame = 0;
      if (!enabled || !activeFace || root.hidden || document.hidden) return;
      activeFace.style.setProperty('--gaze-x', targetX + 'px');
      activeFace.style.setProperty('--gaze-y', targetY + 'px');
      paintedX = targetX;
      paintedY = targetY;
    }

    function aim(x, y) {
      targetX = x;
      targetY = y;
      if (!frame && (x !== paintedX || y !== paintedY)) frame = window.requestAnimationFrame(paint);
    }

    function move(event) {
      if (event.pointerType !== 'mouse' || !enabled || root.hidden || document.hidden) return;
      // Recheck periodically while moving in case the page's unsaved-settings bar shifted the guide.
      if (!bounds || event.timeStamp >= measureAfter) {
        bounds = activeFace.getBoundingClientRect();
        measureAfter = event.timeStamp + 200;
      }
      const dx = event.clientX - bounds.left - bounds.width / 2;
      const dy = event.clientY - bounds.top - bounds.height / 2;
      const distance = Math.hypot(dx, dy);
      if (!bounds.width || !bounds.height || distance > 140) return aim(0, 0);
      // Limit the gaze to a small ellipse. At most one CSS change per display frame.
      const span = Math.max(42, distance);
      aim(Math.round(8 * dx / span) / 4, Math.round(6 * dy / span) / 4);
    }

    function leave(event) {
      if (!event.relatedTarget) aim(0, 0);
    }

    function layoutChanged() {
      reset();
    }

    function refresh() {
      reset();
      privateSkin?.refresh();
      activeFace = faces[panel.hidden ? 0 : 1];
      const next = canTrack && root.dataset.skinMode === 'book' && !media.matches &&
        !root.hidden && !document.hidden && !document.querySelector('dialog[open]');
      root.dataset.skinMotion = next ? 'enabled' : 'off';
      if (enabled === next) return;
      enabled = next;
      if (enabled) {
        document.addEventListener('pointermove', move, {passive:true});
        document.addEventListener('pointerout', leave, {passive:true});
        window.addEventListener('blur', layoutChanged);
      } else {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerout', leave);
        window.removeEventListener('blur', layoutChanged);
      }
    }

    function setMode(value) {
      if (value === 'private' && !privateSkin) {
        try { privateSkin = window.CompanionPrivateSkin?.mount(root); } catch { /* Use the basic bookmark. */ }
      }
      root.dataset.skinMode = value === 'private' && privateSkin ? 'private' : value === 'static' || value === 'private' ? 'static' : 'book';
      privateSkin?.setState(root.dataset.skinState);
      refresh();
    }

    function setState(value) {
      if (states.has(value) && root.dataset.skinState !== value) {
        root.dataset.skinState = value;
        privateSkin?.setState(value);
      }
    }

    media?.addEventListener?.('change', refresh);
    document.addEventListener('visibilitychange', refresh);
    document.addEventListener('toggle', event => {
      if (event.target.tagName === 'DIALOG') refresh();
    }, true);
    window.addEventListener('resize', layoutChanged, {passive:true});
    window.addEventListener('pagehide', layoutChanged);
    refresh();
    return {setMode, setState, refresh};
  }

  window.CompanionSkin = Object.freeze({mount});
})();
