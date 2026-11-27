// Runs in the selected document's isolated extension world. The website sees a
// decorative host; questions and replies stay in the extension-origin frame.
export function applyCompanionOverlay(id, href, expiresAt, enabled, portrait, wavePortrait, expressionPortrait, wryGlints, idlePlay, idlePlayAlt) {
  const slot = '__galateaPageCompanion';
  if (globalThis.__dshSocialLivePage?.id !== id || location.href !== href || Date.now() >= expiresAt) return false;
  globalThis[slot]?.close();
  if (!enabled || document.hidden || !document.documentElement) return false;

  const host = document.createElement('div');
  host.setAttribute('data-galatea-companion', '');
  const root = host.attachShadow({mode:'closed'});
  const css = new CSSStyleSheet();
  css.replaceSync(`
    :host {all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;
      z-index:2147483646!important;overflow:visible!important;display:block!important;pointer-events:none!important;}
    section {position:fixed;top:0;left:0;pointer-events:none;font:14px/1.5 system-ui,sans-serif;color:#374a68;}
    section[data-capturing] {opacity:0!important;}
    section[data-capturing] * {pointer-events:none!important;}
    [data-companion-character] {position:relative;isolation:isolate;display:grid;place-items:center;box-sizing:border-box;min-width:0;min-height:0;
      padding:0;border:0;background:transparent;color:inherit;box-shadow:none;cursor:grab;touch-action:none;
      user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;pointer-events:auto;}
    button[data-dragging] {cursor:grabbing;}
    button:focus-visible {outline:3px solid #536d9d;outline-offset:2px;border-radius:45% 45% 20% 20%;}
    .pose {position:relative;display:grid;place-items:center;width:100%;height:100%;pointer-events:none;transform-origin:50% 93%;}
    .pose img,.pose canvas {display:block;width:100%;height:100%;object-fit:contain;pointer-events:none;}
    .pose .wry-glints {position:absolute;inset:0;opacity:0;}
    @keyframes wry-glint {0%,100%{opacity:0}40%{opacity:1}}
    @media (prefers-reduced-motion: no-preference) {
      .pose .wry-glints {animation:wry-glint 920ms ease-in-out 1;}
    }
    .book {display:grid;place-items:center;position:relative;box-sizing:border-box;width:48%;height:45%;color:#fff;
      background:linear-gradient(135deg,#a6bddc,#5c80af);border-radius:12% 28% 24% 12%;border-left:5px solid #5b7498;
      box-shadow:0 4px 0 #e7dcc6,0 8px 10px #243a561d;font:bold 26px/1 monospace;}
    [data-companion-character]:after {content:"";position:absolute;inset:auto 16% 0;height:5%;border-radius:50%;z-index:-1;
      background:radial-gradient(ellipse,#42648e32,transparent 70%);}
    iframe {position:absolute;display:block;box-sizing:border-box;border:0;margin:0;padding:0;background:transparent;
      color-scheme:light;max-width:none;max-height:none;pointer-events:auto;}
    .notice {position:absolute;bottom:100%;width:max-content;max-width:min(210px,80vw);margin:0 0 4px;padding:7px 11px;
      border:1px solid #a2b4cf;border-radius:14px;background:#fffdf8;color:#374a68;box-shadow:0 3px 12px #33466720;}
    nav {position:fixed;box-sizing:border-box;width:min(202px,calc(100vw - 16px));padding:6px;background:#fffcf7;
      border:1px solid #a2b4cf;border-radius:14px;box-shadow:0 4px 16px #33466730;pointer-events:auto;z-index:2;}
    nav button {display:block;padding:7px 10px;width:100%;text-align:left;font:600 13px/1.5 system-ui,sans-serif;
      color:#364c74;background:transparent;border:0;border-radius:9px;cursor:pointer;}
    nav button:is(:hover,:focus-visible) {background:#e9f0fc;}
    nav p {margin:5px 9px;color:#566581;font-size:12px;}
    [hidden] {display:none!important;}
  `);
  root.adoptedStyleSheets = [css];
  const group = document.createElement('section');
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('data-companion-character','');
  button.setAttribute('aria-label','陪读伙伴：打开或收起对话');
  button.setAttribute('aria-expanded','false');
  button.title = '点击聊天 · 拖动移位 · 右键设置';
  const pose = document.createElement('span');
  pose.className = 'pose';
  pose.setAttribute('aria-hidden','true');
  const book = document.createElement('span');
  book.className = 'book';
  book.textContent = '••';
  pose.append(book);
  button.append(pose);
  const notice = document.createElement('p');
  notice.className = 'notice';
  notice.hidden = true;
  notice.setAttribute('role','status');
  const menu=document.createElement('nav');
  menu.setAttribute('aria-label','本页陪读设置'); menu.hidden=true;
  for (const [command,label] of [['hide','收起网页伙伴'],['stop','结束本页陪读']]) {
    const item=document.createElement('button');
    item.type='button'; item.textContent=label;
    item.addEventListener('click',async e=>{
      if (!e.isTrusted || !current()) return;
      const reply=await chrome.runtime.sendMessage({type:'galatea-companion-command',id,command}).catch(()=>null);
      if (current() && !reply?.value) {menu.hidden=true;flash('请从浏览器工具栏检查陪读状态。');}
    });
    menu.append(item);
  }
  const instructions=document.createElement('p');
  instructions.textContent='更多设置在工具栏的「网页陪读」。';
  menu.append(instructions); group.append(button,notice,menu);
  root.append(group);

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const frameUrl = chrome.runtime.getURL('companion-chat.html');
  const extensionOrigin = new URL(frameUrl).origin;
  let closed = false, frame, capability, frameHeight=92, frameWidth=394, reviewOpen=false, frameReady, loadTimer, handshakeTimer, noticeTimer;
  let pointer, suppressClick = false, dragPosition, actor, waveTimer, gesture, waveUrl, idleUrl, still, idle, loadingPortrait;
  let faceSheet, faceCanvas, glintCanvas, facePort, frameFace='idle', drawnFace, keyboardDragTimer;
  let idlePlayer;
  const activity=e=>{if (e.isTrusted) idlePlayer?.interrupt();};
  const resumeIdle=()=>idlePlayer?.update();
  const pauseIdle=()=>idlePlayer?.suspend();
  const motionChanged=()=>{pauseIdle();resetPose();resumeIdle();};
  const faceTiles={smile:[0,0],squeeze:[143,0],wry:[0,191],delight:[143,191]};
  const clamp = (value,min,max) => Math.max(min,Math.min(value,max));
  function current() {
    return !closed && !document.hidden && location.href === href && Date.now() < expiresAt &&
      globalThis.__dshSocialLivePage?.id === id;
  }
  function layout() {
    const vw = document.documentElement.clientWidth || innerWidth, vh = innerHeight;
    const edge = 8;
    const width = Math.max(32,Math.min(clamp(vw * .115,150,186),vw-2*edge,(vh-2*edge)*.36));
    const height = Math.round(width * 416 / 314);
    const boxWidth=Math.max(32,Math.min(frameWidth,vw-2*edge));
    const maxX = Math.max(edge,vw-edge-width), maxY = Math.max(edge,vh-edge-height);
    const x = dragPosition ? edge + dragPosition.x*(maxX-edge) : Math.max(edge,maxX-8);
    const leftSpace=x-edge,rightSpace=vw-edge-(x+width);
    const beside=reviewOpen && Math.max(leftSpace,rightSpace)>=boxWidth+8;
    const available=Math.max(36,vh-2*edge-(beside?0:height+4));
    const boxHeight=frame?Math.min(frameHeight,available):0;
    const preferredY = dragPosition ? edge + dragPosition.y*(maxY-edge) : Math.max(edge,maxY-64);
    const y = clamp(preferredY,edge,maxY-(frame && !beside ? boxHeight+4 : 0));
    actor = {x,y,maxX,maxY};
    group.style.left = x+'px'; group.style.top = y+'px';
    button.style.width = width+'px'; button.style.height = height+'px';
    if (!menu.hidden) {
      const menuWidth=menu.offsetWidth, menuHeight=menu.offsetHeight;
      menu.style.left=clamp(x>vw/2 ? x-menuWidth+10 : x+width-10,edge,vw-menuWidth-edge)+'px';
      menu.style.top=clamp(y+height*.28,edge,vh-menuHeight-edge)+'px';
    }
    notice.style[x>vw/2?'right':'left'] = '0';
    notice.style[x>vw/2?'left':'right'] = 'auto';
    if (!frame) return;
    const boxX=beside?(leftSpace>=rightSpace ? x-boxWidth-8 : x+width+8):x+(width-boxWidth)/2;
    const boxY=beside?clamp(y+height-boxHeight,edge,vh-boxHeight-edge):y+height+4;
    frame.style.top=(boxY-y)+'px';
    frame.style.left=(clamp(boxX,edge,vw-boxWidth-edge)-x)+'px';
    frame.style.width = boxWidth+'px'; frame.style.height = boxHeight+'px';
  }
  function moveTo(x,y) {
    dragPosition = {x:clamp((x-8)/Math.max(1,actor.maxX-8),0,1),y:clamp((y-8)/Math.max(1,actor.maxY-8),0,1)};
    layout();
  }
  function flash(message) {
    notice.hidden=false; notice.textContent=message;
    clearTimeout(noticeTimer);
    noticeTimer=setTimeout(()=>{notice.hidden=true;},5500);
  }
  function settings() {
    if (!current()) return;
    menu.hidden=true;
    const showMenu=()=>{if (current()) {menu.hidden=false;pauseIdle();layout();menu.querySelector('button').focus({preventScroll:true});}};
    void chrome.runtime.sendMessage({type:'galatea-companion-panel',id}).then(reply=>{
      if (reply?.ok && reply.value===true) return;
      showMenu();
    }).catch(showMenu);
  }
  const dismissMenu=e=>{if (!menu.hidden && !e.composedPath().includes(host)) menu.hidden=true;};
  menu.addEventListener('keydown',e=>{
    if (e.isTrusted && e.key==='Escape') {e.preventDefault();menu.hidden=true;button.focus({preventScroll:true});}
  });
  function resetPose() {
    clearTimeout(waveTimer); waveTimer=undefined;
    gesture?.cancel(); gesture=undefined;
    // Reduced motion switches all continuous animation off. The expression
    // itself is a still image, so typing and dragging feedback remains legible.
    const name=pointer?.drag || keyboardDragTimer!==undefined?'squeeze':frameFace;
    if (faceSheet && Object.hasOwn(faceTiles,name)) {
      faceCanvas??=document.createElement('canvas');
      if (drawnFace!==name) {
        const [x,y]=faceTiles[name];
        faceCanvas.width=143;faceCanvas.height=191;
        faceCanvas.getContext('2d').drawImage(faceSheet,x,y,143,191,0,0,143,191);
        drawnFace=name;
      }
      if (pose.firstChild!==faceCanvas) pose.replaceChildren(faceCanvas);
      if (glintCanvas) {
        if (name==='wry' && !reduced.matches) {
          if (glintCanvas.parentNode!==pose) pose.append(glintCanvas);
        } else glintCanvas.remove();
      }
    } else if (still) pose.replaceChildren(reduced.matches || !idle?.naturalWidth ? still : idle);
    else pose.replaceChildren(book);
  }
  function greet() {
    pauseIdle();
    resetPose();
    if (reduced.matches) return;
    if (waveUrl) {
      const wave = new Image();
      wave.alt=''; wave.draggable=false;
      wave.onerror=resetPose;
      wave.src=waveUrl;
      pose.replaceChildren(wave);
      waveTimer=setTimeout(resetPose,850);
    } else if (pose.animate) {
      gesture=pose.animate([{transform:'rotate(0)'},{transform:'translateY(-3px) rotate(-6deg)',offset:.32},
        {transform:'rotate(4deg)',offset:.65},{transform:'rotate(0)'}],{duration:520,easing:'ease-in-out'});
    }
  }
  function closeFrame(restoreFocus=false) {
    clearTimeout(loadTimer); clearTimeout(handshakeTimer); capability=undefined; frameReady=false;
    facePort?.close();facePort=undefined;
    if (frameFace!=='idle') {frameFace='idle';resetPose();}
    frame?.remove(); frame=undefined;
    button.setAttribute('aria-expanded','false');
    layout();
    if (restoreFocus && current()) button.focus({preventScroll:true});
    resumeIdle();
  }
  function openFrame() {
    if (!current() || frame) return;
    pauseIdle();
    const child=document.createElement('iframe');
    child.title='陪读对话'; child.referrerPolicy='no-referrer'; child.src=frameUrl;
    capability=crypto.randomUUID();frameHeight=92;reviewOpen=false;frameReady=false;frame=child;
    function initialize() {
      if (!current() || frame!==child || frameReady) return;
      // A photograph can temporarily obscure this frame as its document loads.
      // Rechecking the shell cannot create a chat turn.
      if (!globalThis.__galateaCaptureHolds?.size)
        child.contentWindow?.postMessage({type:'galatea-frame-init',id,cap:capability},extensionOrigin);
      clearTimeout(handshakeTimer);
      handshakeTimer=setTimeout(initialize,650);
    }
    child.addEventListener('load',initialize);
    group.append(child); notice.hidden=true;
    button.setAttribute('aria-expanded','true');
    layout();
    loadTimer=setTimeout(()=>{
      if (current() && frame===child && !frameReady) {
        closeFrame(true);
        flash('此页未能打开对话框。可从浏览器工具栏继续聊天。');
      }
    },5000);
  }
  function frameMessage(event) {
    if (!event.isTrusted || !frame || event.source!==frame.contentWindow || event.origin!==extensionOrigin || !current()) return;
    if (event.data?.type==='galatea-frame-size' && Number.isFinite(event.data.height)) {
      frameReady=true; clearTimeout(loadTimer); clearTimeout(handshakeTimer);
      // Keep even the expression/typing signal off the host window's message
      // stream. The dedicated port is given only to our current extension frame.
      if (!facePort) {
        const channel=new MessageChannel();
        facePort=channel.port1;
        facePort.onmessage=({data})=>{
          if (facePort!==channel.port1 || !current() || !['smile','idle','wry','delight'].includes(data) || data===frameFace) return;
          frameFace=data;resetPose();
        };
        frame.contentWindow.postMessage({type:'galatea-frame-expression-port',cap:capability},extensionOrigin,[channel.port2]);
      }
      frameHeight=clamp(Math.ceil(event.data.height),52,530);
      if(Number.isFinite(event.data.width))frameWidth=clamp(Math.round(event.data.width),288,600);
      reviewOpen=event.data.review===true;
      layout();
    } else if (event.data?.type==='galatea-frame-close') closeFrame(true);
  }
  function frameAuthorized(value,allowObscured=false) {
    if (!value || value!==capability || !current() || !host.isConnected || !frame?.isConnected) return false;
    if (allowObscured) return true;
    if (globalThis.__galateaCaptureHolds?.size ||
        !frame.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})) return false;
    const r=frame.getBoundingClientRect();
    if (r.width<=0 || r.height<=0 || r.left<0 || r.right>innerWidth+1 || r.top<0 || r.bottom>innerHeight+1) return false;
    return [.12,.5,.88].every(f=>{
      const x=r.left+r.width/2,y=r.top+r.height*f;
      return document.elementFromPoint(x,y)===host && root.elementFromPoint(x,y)===frame;
    });
  }

  button.addEventListener('pointerdown',e=>{
    if (!e.isTrusted || !current() || !e.isPrimary || e.button!==0) return;
    suppressClick=false;
    pointer={id:e.pointerId,x:e.clientX,y:e.clientY,startX:actor.x,startY:actor.y,drag:false};
    pauseIdle();
    button.setPointerCapture(e.pointerId);
  });
  button.addEventListener('pointermove',e=>{
    if (!e.isTrusted || !pointer || e.pointerId!==pointer.id) return;
    const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;
    if (!pointer.drag && Math.hypot(dx,dy)<6) return;
    if (!pointer.drag) {pointer.drag=true; button.setAttribute('data-dragging',''); resetPose();}
    moveTo(pointer.startX+dx,pointer.startY+dy);
  });
  const finishPointer=e=>{
    if (!e.isTrusted || !pointer || e.pointerId!==pointer.id) return;
    const dragged=pointer.drag;
    suppressClick=dragged || e.type==='pointercancel';
    pointer=undefined; button.removeAttribute('data-dragging');
    if (dragged) resetPose();
    resumeIdle();
  };
  for (const name of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(name,finishPointer);
  button.addEventListener('click',e=>{
    if (!e.isTrusted || !current()) return;
    if (suppressClick && e.detail) {suppressClick=false;return;}
    menu.hidden=true;
    greet();
    if (frame) closeFrame(true); else openFrame();
  });
  button.addEventListener('contextmenu',e=>{
    if (!e.isTrusted) return;
    e.preventDefault(); e.stopPropagation(); settings();
  });
  button.addEventListener('keydown',e=>{
    if (!e.isTrusted || !current()) return;
    if (e.key==='ContextMenu' || (e.key==='F10' && e.shiftKey)) {e.preventDefault();settings();return;}
    if (e.key==='Escape' && frame) {e.preventDefault();closeFrame(true);return;}
    const deltas={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]};
    if (deltas[e.key]) {
      e.preventDefault();moveTo(actor.x+deltas[e.key][0],actor.y+deltas[e.key][1]);
      clearTimeout(keyboardDragTimer);
      keyboardDragTimer=setTimeout(()=>{keyboardDragTimer=undefined;resetPose();},220);
      resetPose();
    }
  });
  function paint() {
    if (!current()) {
      pauseIdle();
      closeFrame(); host.remove(); return;
    }
    if (globalThis.__galateaCaptureHolds?.size) {
      // Interrupt the clip itself. Routine captures between opportunities
      // must not reset minutes of accumulated foreground idle time.
      if (pose.hasAttribute('data-idle-play')) pauseIdle();
      // Removing a live iframe unloads its document (and focus/draft). Fade
      // the entire private subtree for capture instead, with pixel verification.
      if (frame || pointer || root.activeElement) group.setAttribute('data-capturing','');
      else host.remove();
      return;
    }
    group.removeAttribute('data-capturing');
    if (!host.isConnected) document.documentElement.append(host);
    resumeIdle();
  }
  function pixelsHidden() {
    return !host.isConnected || (group.hasAttribute('data-capturing') && getComputedStyle(group).opacity==='0');
  }
  function close() {
    closed=true; idlePlayer?.dispose(); closeFrame(); host.remove();
    clearTimeout(noticeTimer); clearTimeout(waveTimer); clearTimeout(keyboardDragTimer); gesture?.cancel();
    faceSheet?.close();faceSheet=undefined;
    if (idleUrl) URL.revokeObjectURL(idleUrl);
    if (waveUrl) URL.revokeObjectURL(waveUrl);
    if (idle) idle.onload=null;
    reduced.removeEventListener('change',motionChanged);
    removeEventListener('focus',resumeIdle); removeEventListener('blur',pauseIdle);
    for (const type of ['pointerdown','keydown','wheel','input']) document.removeEventListener(type,activity,true);
    document.removeEventListener('visibilitychange',paint);
    document.removeEventListener('pointerdown',dismissMenu,true);
    removeEventListener('resize',layout); removeEventListener('message',frameMessage);
    if (globalThis[slot]?.host===host) delete globalThis[slot];
  }
  (globalThis.__galateaOwnedHosts ??= new WeakSet()).add(host);
  globalThis[slot]={id,host,paint,close,frameAuthorized,upgradePortrait,frameOpen:()=>Boolean(frame?.isConnected && current()),hidden:pixelsHidden};
  document.addEventListener('visibilitychange',paint);
  document.addEventListener('pointerdown',dismissMenu,true);
  addEventListener('resize',layout); addEventListener('message',frameMessage);
  reduced.addEventListener('change',motionChanged);
  addEventListener('focus',resumeIdle); addEventListener('blur',pauseIdle);
  for (const type of ['pointerdown','keydown','wheel','input']) document.addEventListener(type,activity,{capture:true,passive:true});
  layout(); paint();
  function portraitBlob(encoded,clip=false) {
    if (typeof encoded!=='string' || encoded.length>(clip?349528:175000) || !encoded.startsWith('iVBORw0KGgo')) return null;
    const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    const header=new DataView(bytes.buffer),w=header.getUint32(16),h=header.getUint32(20);
    if (clip && (w!==143 || h!==191)) return null;
    return w && h && w<=512 && h<=512 ? new Blob([bytes],{type:'image/png'}) : null;
  }
  async function installStill(encoded) {
    let bitmap;
    try {
      const blob=portraitBlob(encoded);
      if (!blob) return false;
      bitmap=await createImageBitmap(blob);
      if (!current()) return false;
      const canvas=document.createElement('canvas'); canvas.width=bitmap.width; canvas.height=bitmap.height;
      canvas.getContext('2d').drawImage(bitmap,0,0);
      still=canvas;
      idle=new Image(); idle.alt=''; idle.draggable=false;
      idleUrl=URL.createObjectURL(blob);
      idle.onload=()=>{if (!closed && !waveTimer) resetPose();};
      idle.src=idleUrl;
      resetPose();
      return true;
    } catch { return false; }
    finally {bitmap?.close();}
  }
  async function upgradePortrait(encoded,waveEncoded,expressionsEncoded,glintsEncoded,clipEncoded,alternateEncoded) {
    if (!current() || typeof encoded!=='string') return false;
    if (!still) {
      loadingPortrait ??= installStill(encoded).finally(()=>{loadingPortrait=undefined;});
      if (!await loadingPortrait || !current()) return false;
    }
    if (!waveUrl && waveEncoded) {
      try {
        const wave=portraitBlob(waveEncoded);
        if (wave) waveUrl=URL.createObjectURL(wave);
      } catch { /* A malformed optional gesture cannot displace the approved idle image. */ }
    }
    if (!faceSheet && expressionsEncoded) {
      let decoded;
      try {
        const blob=portraitBlob(expressionsEncoded);
        if (blob) decoded=await createImageBitmap(blob);
        if (current() && !faceSheet && decoded?.width===286 && decoded.height===382) {
          faceSheet=decoded;decoded=undefined;
          if (pointer?.drag || frameFace!=='idle' || keyboardDragTimer!==undefined) resetPose();
        }
      } catch { /* Neutral and waving poses still work without the optional sheet. */ }
      finally {decoded?.close();}
    }
    if (faceSheet && !glintCanvas && typeof glintsEncoded==='string' && glintsEncoded.length<=10924) {
      let bitmap;
      try {
        const blob=portraitBlob(glintsEncoded);
        if (blob) bitmap=await createImageBitmap(blob);
        if (current() && !glintCanvas && bitmap?.width===143 && bitmap.height===191) {
          const layer=document.createElement('canvas'); layer.className='wry-glints';
          layer.width=bitmap.width;layer.height=bitmap.height;
          layer.getContext('2d').drawImage(bitmap,0,0);
          glintCanvas=layer;
          if (frameFace==='wry') resetPose();
        }
      } catch { /* The static tears remain visible if the optional layer cannot load. */ }
      finally {bitmap?.close();}
    }
    if (clipEncoded && !idlePlayer && current()) {
      idlePlayer=globalThis.createCompanionIdleClip?.({
        eligible:()=>current() && expiresAt-Date.now()>7100 && document.hasFocus() && host.isConnected &&
          !reduced.matches && !frame && !pointer && menu.hidden && frameFace==='idle' && !globalThis.__galateaCaptureHolds?.size,
        hasAlternate:()=>Boolean(alternateEncoded),
        load:slot=>portraitBlob(slot===1?alternateEncoded:clipEncoded,true),
        show(image,slot){image.dataset.slot=String(slot);pose.replaceChildren(image);pose.setAttribute('data-idle-play','playing');},
        hide(image){pose.removeAttribute('data-idle-play');if (image.parentNode===pose) resetPose();},
      });
      resumeIdle();
    }
    return true;
  }
  // The same path can later replace a placeholder while its composer has focus.
  void upgradePortrait(portrait,wavePortrait,expressionPortrait,wryGlints,idlePlay,idlePlayAlt);
  return true;
}

export async function captureOverlayGate(operation, token) {
  const holds = globalThis.__galateaCaptureHolds ??= new Map();
  const companion = () => globalThis.__galateaPageCompanion;
  function release() {
    clearTimeout(holds.get(token)?.timer);
    if (holds.delete(token) && !holds.size) companion()?.paint();
  }
  if (operation === 'release') {
    release();
    return true;
  }
  // A browser extension reload can orphan an earlier isolated world. If its
  // host still exists we cannot acknowledge a clean frame. Never remove a
  // node based on a marker a website itself can supply.
  function clear() {
    if (document.hidden || performance.now() >= (holds.get(token)?.until ?? 0)) return false;
    const overlay=companion();
    if (overlay && !overlay.hidden()) return false;
    const first=document.querySelector('[data-galatea-companion]');
    if (!first) return true;
    // An open chat stays mounted and transparent to preserve its focused frame.
    // Only the owned host may remain, never an orphan from another document.
    return first===overlay?.host && document.querySelectorAll('[data-galatea-companion]').length===1;
  }
  if (operation === 'finish') {
    const clean = clear();
    release();
    return clean;
  }
  if (operation !== 'hide' || !token || document.hidden) return false;
  const overlay = companion();
  // A slow screenshot may finish after we have already restored the partner.
  // Overlapping captures share the earliest deadline and cannot prolong a blink.
  const now = performance.now();
  const until = Math.min(now + (overlay ? 180 : 5000), ...Array.from(holds.values(), hold => hold.until));
  if (until <= now) return false;
  holds.set(token, { until, timer:setTimeout(release, until-now) });
  overlay?.paint();
  if (overlay) {
    // A missing paint acknowledgement (hidden/frozen tab) invalidates this image.
    const painted = await new Promise(resolve => {
      const timeout = setTimeout(resolve, 350);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(timeout);
        resolve(true);
      }));
    });
    if (!painted) return false;
  }
  return clear();
}

export async function captureWithoutCompanion(api, tabId, documentId, capture) {
  const token = crypto.randomUUID();
  async function gate(operation) {
    const rows = await api.scripting.executeScript({ target:{tabId,documentIds:[documentId]},world:'ISOLATED',
      func:captureOverlayGate,args:[operation,token] });
    return rows?.length === 1 && rows[0].frameId === 0 && rows[0].documentId === documentId && rows[0].result === true;
  }
  let finished = false;
  try {
    if (!await gate('hide').catch(() => false)) return null;
    const image = await capture();
    // Check and restore inside the same injection, before transferring or
    // processing the screenshot elsewhere.
    const clean = await gate('finish').catch(() => undefined);
    finished = clean !== undefined;
    return clean ? image : null;
  } finally {
    // Release only our lock; concurrent continuous and one-off captures can overlap.
    if (!finished) await gate('release').catch(() => {});
  }
}
