// Shared display policy for the console and the extension's isolated world.
// The packaging test keeps the two standalone browser copies identical.
(() => {
  if (globalThis.createCompanionIdleClip) return;
  function createCompanionIdleClip({eligible,hasAlternate=()=>false,load,show,hide}) {
    let timer, finish, image, url, loading=false, ticket=0, cooldown=0, previousSlot, disposed=false;
    const cached=[], failed=new Set();
    function selectSlot() {
      if (hasAlternate() && !failed.has(1) && (previousSlot===0 || failed.has(0))) return 1;
      return failed.has(0) ? null : 0;
    }
    const ready=()=>!disposed && eligible() && selectSlot()!==null;
    function clearPicture() {
      ++ticket;
      loading=false;
      clearTimeout(finish); finish=undefined;
      if (image) {
        const previous=image;
        previous.onload=previous.onerror=null;
        image=undefined;
        hide(previous);
        previous.removeAttribute('src');
      }
      if (url) URL.revokeObjectURL(url);
      url=undefined;
    }
    function suspend() {
      clearTimeout(timer); timer=undefined;
      clearPicture();
    }
    function update() {
      if (!ready()) {suspend();return;}
      if (timer!==undefined || image || loading) return;
      const now=performance.now();
      const due=Math.max(now+75000+Math.random()*60000,cooldown);
      timer=setTimeout(()=>{
        timer=undefined;
        if (!ready()) return;
        // Sleeping machines and background tabs never receive a catch-up turn.
        if (performance.now()>due+5000 || Math.random()>=.40) {update();return;}
        void play();
      },Math.max(0,due-now));
    }
    async function play() {
      const attempt=++ticket;
      const slot=selectSlot();
      loading=true;
      cooldown=performance.now()+240000;
      try {
        cached[slot]??=Promise.resolve(load(slot));
        const blob=await cached[slot];
        if (attempt!==ticket) return;
        if (!blob || blob.size<45 || blob.size>262144) throw Error('clip size');
        loading=false;
        if (!ready()) return;
        const next=new Image();
        image=next;
        url=URL.createObjectURL(blob);
        next.alt=''; next.draggable=false;
        next.onerror=()=>{failed.add(slot);suspend();update();};
        next.onload=()=>{
          if (attempt!==ticket || !ready()) {suspend();return;}
          if (next.naturalWidth!==143 || next.naturalHeight!==191) {next.onerror();return;}
          previousSlot=slot;
          show(next,slot);
        };
        // Fresh object URLs restart a once-only APNG even in a warm browser.
        next.src=url;
        finish=setTimeout(()=>{clearPicture();update();},7100);
      } catch {
        if (attempt===ticket) {failed.add(slot);suspend();update();}
        else cached[slot]=undefined;
      }
    }
    const interrupt=()=>{suspend();update();};
    return {update,interrupt,suspend,dispose(){disposed=true;suspend();cached.length=0;}};
  }
  globalThis.createCompanionIdleClip=createCompanionIdleClip;
})();
