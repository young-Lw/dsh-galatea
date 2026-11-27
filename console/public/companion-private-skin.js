// Paint a local skin on the guide's character button. No question,
// conversation or account data reaches the renderer.
(() => {
  const directory = '/art/companion/';
  const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
  function sampleCurve(keys,time) {
    if (time <= 0) return keys[0][1];
    for (let i=1; i<keys.length; i++) {
      const [end,b]=keys[i], [start,a]=keys[i-1];
      if (time <= end) {
        const t=clamp((time-start)/(end-start),0,1);
        return a+(b-a)*t*t*(3-2*t);
      }
    }
    return keys.at(-1)[1];
  }
  const vertexSource = `attribute vec2 position,uv; uniform vec2 origin,extent; uniform float unit;
    varying vec2 tex; void main(){vec2 p=origin+vec2(position.x,-position.y)*unit;
    gl_Position=vec4(p/extent*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);tex=uv;}`;
  const fragmentSource = `precision mediump float; varying vec2 tex; uniform sampler2D atlas;
    uniform float opacity; void main(){gl_FragColor=texture2D(atlas,tex)*opacity;}`;

  function makeRenderer(gl, data, atlas) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error('skin shader');
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('skin program');
    gl.useProgram(program);
    const uniform = name => gl.getUniformLocation(program, name);
    gl.uniform2fv(uniform('extent'), data.canvas);
    gl.uniform2fv(uniform('origin'), data.origin);
    gl.uniform1f(uniform('unit'), data.unit);
    gl.uniform1i(uniform('atlas'), 0);
    const opacityLocation = uniform('opacity');
    const vertexLocation = gl.getAttribLocation(program, 'position');
    const uvLocation = gl.getAttribLocation(program, 'uv');
    gl.enableVertexAttribArray(vertexLocation);
    gl.enableVertexAttribArray(uvLocation);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR);
    // Thin lashes and sleeve outlines shrink severalfold at launcher size.
    // WebGL 1 only accepts mipmaps for power-of-two textures.
    const powerOfTwo = n => n > 0 && (n & (n-1)) === 0;
    if (powerOfTwo(atlas.naturalWidth) && powerOfTwo(atlas.naturalHeight)) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    function buffer(target, bytes, usage) {
      const result = gl.createBuffer();
      gl.bindBuffer(target, result);
      gl.bufferData(target, bytes, usage);
      return result;
    }
    const parts = data.layout.map((part, i) => {
      const base = data.neutral[i];
      return {i, base, xy:new Float32Array(base.pos.length),
        uv:buffer(gl.ARRAY_BUFFER, new Float32Array(part.uv), gl.STATIC_DRAW),
        vertices:buffer(gl.ARRAY_BUFFER, base.pos.length * 4, gl.DYNAMIC_DRAW),
        index:buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(part.tri), gl.STATIC_DRAW), count:part.tri.length};
    }).sort((a,b) => a.base.order-b.base.order);

    // Fetch neighboring keyforms once per axis. All the guide poses have
    // fixed draw order. Vertices and opacity from the Core are interpolated.
    const axes = Object.entries(data.keyedPoses).map(([id, keys]) => ({id, keys, rest:data.parameters[id].default}));
    function draw(pose) {
      const active = [];
      for (const {id, keys, rest} of axes) {
        const value = pose[id] ?? rest;
        if (value === rest) continue;
        let high = keys.findIndex(k => k[0] >= value);
        if (high < 0) high = keys.length-1;
        const [b, end] = keys[high], [a, start] = keys[Math.max(high-1, 0)];
        active.push([start, end, a === b ? 0 : clamp((value-a)/(b-a),0,1)]);
      }
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      const scale = Math.min(width/data.canvas[0], height/data.canvas[1]);
      const w = Math.round(data.canvas[0]*scale), h = Math.round(data.canvas[1]*scale);
      gl.viewport(Math.floor((width-w)/2), Math.floor((height-h)/2), w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const {i, base, xy, uv, vertices, index, count} of parts) {
        let opacity = base.opacity;
        for (const [a,b,mix] of active) opacity += a[i].opacity-base.opacity+mix*(b[i].opacity-a[i].opacity);
        if (opacity <= .001) continue;
        xy.set(base.pos);
        for (const [a,b,mix] of active) {
          const lo=a[i].pos, hi=b[i].pos;
          for (let j=0; j<xy.length; j++) xy[j] += lo[j]-base.pos[j]+mix*(hi[j]-lo[j]);
        }
        gl.uniform1f(opacityLocation, Math.min(1,opacity));
        gl.bindBuffer(gl.ARRAY_BUFFER, uv);
        gl.vertexAttribPointer(uvLocation,2,gl.FLOAT,false,0,0);
        gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
        gl.bufferSubData(gl.ARRAY_BUFFER,0,xy);
        gl.vertexAttribPointer(vertexLocation,2,gl.FLOAT,false,0,0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,index);
        gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,0);
      }
    }
    const clip=data.motions?.meal;
    const validCurve = keys => Array.isArray(keys) && keys.length>=2 && keys.length<=120 &&
      keys[0]?.[0]===0 && keys.every((point,i)=>Array.isArray(point) && point.length===2 &&
        Number.isFinite(point[0]) && Number.isFinite(point[1]) && point[1]>=0 && point[1]<=1 &&
        point[0]<=30 && (i===0 || point[0]>keys[i-1][0]));
    return {draw,meal:data.keyedPoses.ParamEat && validCurve(clip?.hand) && validCurve(clip?.mouth) ? clip : null};
  }

  function mount(root) {
    const panel = root.querySelector('#companion-guide-panel');
    const character = root.querySelector('#companion-guide-launcher .guide-mascot');
    if (!panel || !character) return null;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const poster = new Image();
    poster.className = 'guide-private-poster'; poster.alt = ''; poster.draggable = false;
    const canvas = document.createElement('canvas');
    canvas.className = 'guide-private-canvas';
    canvas.setAttribute('aria-hidden','true');
    character.append(poster,canvas);
    let posterReady = false, pending = null, renderer = null, disabled = false;
    let ticking = false, timer = 0, frame = 0, elapsed = 0, last = null;
    let aimX = 0, aimY = 0, x = 0, y = 0, bounds = null, measured = 0;
    let state = 'idle', stateStart = -10, greetingStart = -10, panelOpen = !panel.hidden;
    let mealUntil = 0, mealStart = null;
    let logicalWidth = 0, logicalHeight = 0;
    const visible = () => root.dataset.skinMode === 'private' && !root.hidden && !document.hidden && !document.querySelector('dialog[open]');
    const animate = () => visible() && !reduced.matches && !disabled;

    function setRendererLabel() {
      if (root.dataset.skinMode !== 'private') {
        delete root.dataset.privateRenderer;
        delete root.dataset.privateMotion;
        delete root.dataset.lifeMotion;
        return;
      }
      root.dataset.privateRenderer = renderer && animate() ? 'animated' : posterReady ? 'poster' : 'bookmark';
      root.dataset.privateMotion = ticking ? 'running' : 'paused';
      if (!ticking) delete root.dataset.lifeMotion;
    }
    function pointer(event) {
      if (event.pointerType !== 'mouse') return;
      if (!bounds || event.timeStamp >= measured+180) {
        bounds = character.getBoundingClientRect();
        measured = event.timeStamp;
      }
      const dx = event.clientX-bounds.left-bounds.width/2, dy = event.clientY-bounds.top-bounds.height/2;
      const distance = Math.hypot(dx,dy), span = Math.max(36,distance);
      aimX = distance <= 140 ? dx/span : 0;
      aimY = distance <= 140 ? -dy/span : 0;
    }
    function recenter(event) { if (!event.relatedTarget) aimX = aimY = 0; }
    function sizeChanged() { logicalWidth = logicalHeight = 0; bounds = null; }
    function fitCanvas() {
      if (!logicalWidth || !logicalHeight) {
        const rect = character.getBoundingClientRect();
        logicalWidth = rect.width;
        logicalHeight = rect.height;
      }
      if (!logicalWidth || !logicalHeight) return;
      // Use the actual stage dimensions at the current breakpoint and zoom.
      // Cap oversampling on very dense displays to keep the small scene inexpensive.
      const dpr = clamp(window.devicePixelRatio || 1,1,2.5);
      const width = Math.max(1,Math.round(logicalWidth*dpr));
      const height = Math.max(1,Math.round(logicalHeight*dpr));
      if (canvas.width !== width || canvas.height !== height) { canvas.width=width; canvas.height=height; }
    }
    function pause() {
      ticking = false; last = null; bounds = null;
      mealUntil = 0; mealStart = null;
      clearTimeout(timer); cancelAnimationFrame(frame);
      document.removeEventListener('pointermove', pointer);
      document.removeEventListener('pointerout', recenter);
      x = y = aimX = aimY = 0;
    }
    function draw(stamp) {
      if (!ticking || !animate()) { refresh(); return; }
      const dt = last === null ? 0 : clamp((stamp-last)/1000,0,.15);
      elapsed += dt; last = stamp;
      const approach = 1-Math.exp(-dt*12);
      x += (aimX-x)*approach; y += (aimY-y)*approach;
      fitCanvas();
      const since = elapsed-stateStart, greet = elapsed-greetingStart;
      // One pair of arms: finish a greeting already under way, then give the
      // meal the hands. A reply can still appear while the character eats.
      const meal=renderer.meal;
      if (!meal || mealUntil<=Date.now()) mealStart=null;
      else if (mealStart===null && greet>=2.5 && !(state==='answering' && since<1.78)) mealStart=elapsed;
      const eating=mealStart!==null;
      if (eating) root.dataset.lifeMotion='meal'; else delete root.dataset.lifeMotion;
      const mealLength=eating?meal.hand.at(-1)[0]:0;
      const clipTime=eating?(elapsed-mealStart)%(mealLength+2.4):0;
      const bite=eating && clipTime<mealLength;
      const nod = !bite && state === 'answering' && since<.84 ? .7*Math.sin(Math.PI*since/.84)**2 : 0;
      const blink = nod || state==='answering' && since<1.8 ? 0 : Math.max(0,1-Math.abs(elapsed%4.8-4.4)/.13);
      const mouth = bite ? sampleCurve(meal.mouth,clipTime) : state === 'answering' && since>=.84 && since<1.78 ? .63*Math.sin((since-.84)*Math.PI*3.2)**2 : 0;
      const wave = eating || greet<0 || greet>=2.5 ? 0 : Math.min(1,greet/.6,(2.5-greet)/.6) * (.9+.1*Math.cos(2*Math.PI*(greet-.6)/.61));
      const glance = state==='searching' ? .4 : state==='unavailable' ? -.4 : 0;
      // A brief upward/downward glance gives way to the user's pointer.
      const expression = glance * Math.sin(Math.PI*clamp(since/1.2,0,1))**2;
      try {
        renderer.draw({ParamEat:bite?sampleCurve(meal.hand,clipTime):0,ParamEyeLOpen:1-blink,ParamEyeROpen:1-blink,ParamEyeBallX:x,ParamEyeBallY:clamp(y+expression,-1,1),
          ParamAngleZ:x*2.1,ParamBreath:.5-.5*Math.cos(elapsed*Math.PI/2),ParamWave:wave,ParamNod:nod,ParamMouthOpenY:mouth});
      } catch { disabled=true; renderer=null; refresh(); return; }
      const interval = bite || wave || nod || mouth || Math.abs(aimX-x)>.02 || Math.abs(aimY-y)>.02 ? 1000/24 : 1000/12;
      timer = setTimeout(() => { if (ticking) frame=requestAnimationFrame(draw); }, interval);
    }
    async function load(signal) {
      const gl = canvas.getContext('webgl',{alpha:true,antialias:true,premultipliedAlpha:true,powerPreference:'low-power'});
      if (!gl) throw Error('webgl');
      const loadFile = async (name, format) => {
        const response = await fetch(directory+name, {signal});
        if (!response.ok) throw Error('skin asset');
        return response[format]();
      };
      const [geometry, blob] = await Promise.all([loadFile('geometry.json','json'),loadFile('atlas.png','blob')]);
      const img = new Image(), source = URL.createObjectURL(blob);
      try {
        img.src=source; await img.decode();
        signal.throwIfAborted();
        if (gl.isContextLost()) throw Error('context lost');
        return makeRenderer(gl,geometry,img);
      } finally { URL.revokeObjectURL(source); }
    }
    function refresh() {
      if (!panelOpen && !panel.hidden && visible() && !reduced.matches) greetingStart=elapsed;
      panelOpen = !panel.hidden;
      sizeChanged();
      if (visible() && !poster.hasAttribute('src')) poster.src=directory+'neutral.png';
      if (!animate()) {
        mealUntil=0; mealStart=null;
        if (pending) { pending.abort(); pending=null; }
        if (ticking) pause();
      } else if (!renderer && !pending) {
        const attempt = new AbortController(); pending=attempt;
        load(attempt.signal).then(paint => {
          if (pending === attempt) renderer=paint;
        }).catch(() => { if (pending === attempt) disabled=true; }).finally(() => {
          if (pending === attempt) { pending=null; refresh(); }
        });
      } else if (renderer && !ticking) {
        ticking=true; last=null;
        document.addEventListener('pointermove',pointer,{passive:true});
        document.addEventListener('pointerout',recenter,{passive:true});
        frame=requestAnimationFrame(draw);
      }
      setRendererLabel();
    }
    function setState(value) {
      if (state !== value) { state=value; stateStart=elapsed; }
    }
    poster.onload = () => { posterReady=true; setRendererLabel(); };
    poster.onerror = () => { posterReady=false; setRendererLabel(); };
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault(); disabled=true; renderer=null; refresh();
    });
    canvas.addEventListener('webglcontextrestored', () => { disabled=false; refresh(); });
    document.addEventListener('visibilitychange',refresh);
    document.addEventListener('companion-meal',({detail}) => {
      mealUntil = animate() && Number.isFinite(detail) ? detail : 0;
      if (!mealUntil) mealStart = null;
    });
    document.addEventListener('toggle',event => { if (event.target.tagName === 'DIALOG') refresh(); },true);
    reduced.addEventListener('change',refresh);
    window.addEventListener('pagehide', () => { if (pending) { pending.abort(); pending=null; } pause(); setRendererLabel(); });
    window.addEventListener('pageshow',refresh);
    if (window.ResizeObserver) new ResizeObserver(sizeChanged).observe(character);
    else window.addEventListener('resize',sizeChanged,{passive:true});
    refresh();
    return {refresh,setState};
  }
  // Only the character button owns this gesture. The form, answers and underlying
  // console remain ordinary interactive DOM, including while the stage is moved.
  function mountStage(root,launcher,panel,question,dock) {
    const mascot = launcher.querySelector('.guide-mascot');
    const pose = document.createElement('span');
    pose.className = 'guide-private-expression';
    mascot.append(pose);
    let supported = false, sheet = null, ready = false, loading = 0;
    let reaction = '', reactionTimer = 0, composing = false;
    let pointer = null, position = null, suppressClick = false;
    const active = () => root.dataset.skinMode === 'private' && !root.hidden && !document.hidden && !document.querySelector('dialog[open]');
    const draggable = () => active() && ['animated','poster'].includes(root.dataset.privateRenderer);
    const edge = 8;
    const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let idleAvailable=false, idleAlternate=false, mealUntil=0;
    const idlePlayer=window.createCompanionIdleClip?.({
      eligible:()=>idleAvailable && active() && document.hasFocus() && reduced?.matches===false &&
        panel.hidden && !pointer && !reaction && mealUntil<=Date.now() && root.dataset.privateRenderer==='animated',
      hasAlternate:()=>idleAlternate,
      async load(slot) {
        const response=await fetch(directory+(slot===1?'idle-play-alt.png':'idle-play.png'),{credentials:'same-origin'});
        if (!response.ok) throw Error('clip unavailable');
        return response.blob();
      },
      show(image,slot) {
        image.className='guide-private-idle';
        image.dataset.slot=String(slot);
        mascot.append(image);
        root.dataset.idlePlay='playing';
      },
      hide(image) {image.remove();delete root.dataset.idlePlay;},
    });

    function paint() {
      const face = pointer?.moved ? 'squeeze' : panel.hidden ? '' : reaction;
      if (ready && face && active()) root.dataset.petFace = face;
      else delete root.dataset.petFace;
    }
    function react(face,ms = 0) {
      window.clearTimeout(reactionTimer);
      reaction = active() && !panel.hidden ? face : '';
      if (reaction && ms > 0) reactionTimer = window.setTimeout(() => react(''),ms);
      paint();
    }
    function refresh() {
      if (!active()) { release(); composing=false; react(''); }
      if (supported && active() && !sheet) {
        const current = ++loading;
        sheet = new Image();
        sheet.alt = ''; sheet.draggable = false;
        sheet.src = directory+'expression-poses.png';
        const image = sheet;
        image.decode().then(() => {
          if (current !== loading || image.naturalWidth !== 286 || image.naturalHeight !== 382) return;
          ready = true;
          pose.replaceChildren(image);
          paint();
        }).catch(() => { /* The original mesh or poster stays visible. */ });
      }
      layout();
      paint();
      idlePlayer?.update();
    }
    function setAvailable(value,glints,clip,alternate) {
      idleAvailable=clip===true;
      idleAlternate=alternate===true;
      idlePlayer?.update();
      if (value && glints) root.dataset.wryGlints='true';
      else delete root.dataset.wryGlints;
      if (supported === value) return;
      supported = value;
      if (!value) { ++loading; ready = false; sheet = null; pose.replaceChildren(); }
      refresh();
    }
    function setState(state) {
      composing = false;
      if (state === 'answering') react('delight',1550);
      else if (state === 'unavailable') react('wry',2100);
      else react('');
      idlePlayer?.update();
    }
    const typing = () => react(question.value || composing ? 'smile' : '',composing ? 0 : 1350);
    question.addEventListener('compositionstart',() => { composing=true; typing(); });
    question.addEventListener('compositionend',() => { composing=false; typing(); });
    question.addEventListener('input',typing);
    question.addEventListener('blur',() => { composing=false; if (reaction==='smile') react(''); });

    // The saved point is the actor's top-left in this document. Opening the wider
    // form or changing which side has room for a bubble does not move the actor.
    const cssPx = (key,value) => root.style.setProperty('--stage-'+key,Math.round(value)+'px');
    function layout() {
      if (!position || !draggable()) return;
      const {width:w,height:h} = launcher.getBoundingClientRect();
      if (!w || !h) return;
      const viewport = document.documentElement;
      const width = viewport.clientWidth, height = viewport.clientHeight;
      const bar = document.querySelector('#savebar:not(.hidden)');
      const floor = Math.min(height,bar?.getBoundingClientRect().top ?? height);
      const underfoot = 86;
      const x = clamp(position.x,edge,width-w-edge);
      const y = clamp(position.y,edge,floor-h-underfoot-edge);
      const spaceLeft = x-edge, spaceRight = width-x-w-edge;
      const onLeft = spaceRight >= spaceLeft;
      const formWidth = Math.min(300,width-32);
      root.dataset.freePosition = 'true';
      root.classList.toggle('guide-on-left',onLeft);
      dock.textContent = onLeft ? '移到右侧' : '移到左侧';
      cssPx('x',x); cssPx('y',y);
      cssPx('controls',clamp(x+(w-formWidth)/2,edge,width-formWidth-edge)-x);
      const side = Math.max(spaceLeft,spaceRight);
      let bubbleWidth, bubbleX, bubbleBottom, bubbleHeight;
      if (side >= 185) {
        bubbleWidth = Math.min(345,side-4);
        bubbleX = onLeft ? x+w+4 : x-bubbleWidth-4;
        bubbleBottom = clamp(y+h-14,Math.min(210,floor-edge),floor-edge);
        bubbleHeight = Math.min(460,bubbleBottom-edge);
      } else {
        bubbleWidth = Math.min(326,width-2*edge);
        bubbleX = clamp(x+(w-bubbleWidth)/2,edge,width-bubbleWidth-edge);
        const above = y-edge, below = floor-(y+h+underfoot+edge);
        bubbleBottom = above >= below ? y-3 : floor-edge;
        bubbleHeight = Math.min(330,Math.max(above,below)-4);
      }
      cssPx('bubble-x',bubbleX); cssPx('bubble-width',bubbleWidth);
      cssPx('bubble-bottom',height-bubbleBottom); cssPx('bubble-height',Math.max(58,bubbleHeight));
    }
    function resetPosition() {
      position = null;
      delete root.dataset.freePosition;
    }
    function release() {
      if (!pointer) return;
      const {id,moved} = pointer;
      pointer = null;
      suppressClick = moved;
      delete root.dataset.petDragging;
      if (launcher.hasPointerCapture?.(id)) launcher.releasePointerCapture(id);
      paint();
      idlePlayer?.update();
    }
    launcher.addEventListener('pointerdown',event => {
      if (!draggable() || pointer || event.button !== 0 || !event.isPrimary) return;
      suppressClick = false;
      const rect = launcher.getBoundingClientRect();
      pointer = {id:event.pointerId,x:event.clientX,y:event.clientY,left:rect.left,top:rect.top,moved:false};
      idlePlayer?.suspend();
      launcher.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    launcher.addEventListener('pointermove',event => {
      if (event.pointerId !== pointer?.id) return;
      const dx = event.clientX-pointer.x, dy = event.clientY-pointer.y;
      if (!pointer.moved && Math.hypot(dx,dy)<6) return;
      pointer.moved = true;
      root.dataset.petDragging = 'true';
      position = {x:pointer.left+dx,y:pointer.top+dy};
      layout(); paint();
    });
    for (const name of ['pointerup','pointercancel','lostpointercapture'])
      launcher.addEventListener(name,event => { if (event.pointerId===pointer?.id) release(); });
    launcher.addEventListener('click',event => {
      if (suppressClick && event.detail !== 0) { event.preventDefault(); event.stopImmediatePropagation(); }
      suppressClick = false;
    },true);
    const arrows = {ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]};
    launcher.addEventListener('keydown',event => {
      const delta = arrows[event.key];
      if (!delta || !draggable() || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      event.preventDefault();
      const {left,top} = launcher.getBoundingClientRect();
      position = {x:left+delta[0],y:top+delta[1]};
      layout();
    });
    window.addEventListener('resize',layout,{passive:true});
    window.addEventListener('blur',() => { release(); composing=false; react(''); idlePlayer?.suspend(); });
    document.addEventListener('visibilitychange',refresh);
    if (idlePlayer) {
      window.addEventListener('focus',idlePlayer.update);
      window.addEventListener('pagehide',idlePlayer.suspend);
      window.addEventListener('pageshow',idlePlayer.update);
      reduced?.addEventListener('change',idlePlayer.interrupt);
      for (const type of ['pointerdown','keydown','wheel','input'])
        document.addEventListener(type,idlePlayer.interrupt,{capture:true,passive:true});
      document.addEventListener('companion-meal',({detail})=>{
        mealUntil=Number.isFinite(detail)?detail:0;
        idlePlayer.update();
      });
      if (window.MutationObserver) new MutationObserver(idlePlayer.update).observe(root,{
        attributes:true,attributeFilter:['hidden','data-skin-mode','data-private-renderer']});
      if (window.MutationObserver) new MutationObserver(idlePlayer.update).observe(panel,{attributes:true,attributeFilter:['hidden']});
    }
    document.addEventListener('toggle',event => { if (event.target.tagName === 'DIALOG') refresh(); },true);
    const bar = document.getElementById('savebar');
    if (bar && window.MutationObserver) new MutationObserver(layout).observe(bar,{attributes:true,attributeFilter:['class']});
    return {resetPosition,refresh,setAvailable,setState};
  }
  window.CompanionPrivateSkin = Object.freeze({mount,mountStage});
})();
