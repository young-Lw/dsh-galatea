// The trusted popup owns this short-lived view. Polling can recover an existing
// turn after a disconnect, but never creates a turn or sends it again.
export function createPanelChat({call, view, now=Date.now, uuid=()=>crypto.randomUUID(),
    later=setTimeout, cancel=clearTimeout}) {
  let page, timer, expiry, epoch=0, busy=false, pending, submittedDraft, initialized=false;
  function enable() { view.enable(Boolean(page && initialized && !busy && !pending)); }
  function current(version) { return page && epoch===version && page.expiresAt>now() && view.visible(); }
  function plan(ms) {
    cancel(timer);
    if (!page) return;
    timer=later(() => {
      if (page.expiresAt<=now()) setPage(null);
      else void exchange();
    },Math.min(ms,Math.max(0,page.expiresAt-now())));
  }
  function setPage(next) {
    const valid=next && !next.navigating && next.expiresAt>now() ? next : null;
    if (valid?.id===page?.id && valid?.expiresAt===page?.expiresAt) return;
    epoch++;
    cancel(timer);
    cancel(expiry);
    page=valid;
    busy=false; pending=undefined; submittedDraft=undefined; initialized=false;
    view.reset(Boolean(valid));
    enable();
    if (page) { expiry=later(()=>setPage(null),page.expiresAt-now()); plan(0); }
  }
  async function exchange(text) {
    if (!page || busy || !view.visible()) return;
    if (text!==undefined && (!initialized || pending || typeof text!=='string' || !text.trim() || text.length>600)) return;
    if (page.expiresAt<=now()) { setPage(null); return; }
    const version=epoch, id=page.id;
    cancel(timer);
    busy=true;
    let pause=page.chatTarget==='browser'?3500:8000;
    let submitReturned=false;
    if (text!==undefined) { pending=uuid(); submittedDraft=text; view.submitted?.(); view.note('正在提交…'); }
    enable();
    try {
      const turn=await call(text!==undefined?'panel-submit':'panel-poll',
        {id,...(pending?{requestId:pending}:{}),...(text!==undefined?{text:text.trim()}:{})});
      submitReturned=true;
      if (!current(version)) return;
      initialized=true;
      if (!turn) {
        view.note(pending?'未找到这条提问，可以重新提交。':'');
        pending=undefined; submittedDraft=undefined;
        return;
      }
      if (pending && turn.requestId!==pending) throw Error('Wrong turn');
      if (submittedDraft!==undefined) {view.acceptDraft(submittedDraft);submittedDraft=undefined;}
      view.put(turn);
      if (turn.state==='pending') {
        pending=turn.requestId;
        view.note('正在等角色回复…');
        pause=1600;
      } else if (turn.state==='ready') {
        pending=turn.requestId;
        // A closed popup, a background document, or an unpainted reply has
        // not delivered anything. The next visible popup can resume this ID.
        await view.afterPaint();
        if (!current(version)) return;
        if (!view.shown(turn.requestId)) { view.note('滚动到回复后确认显示。'); pause=2000; return; }
        const ack=await call('panel-ack',{id,requestId:turn.requestId});
        if (!current(version)) return;
        if (ack?.state!=='displayed' || ack.requestId!==turn.requestId) throw Error('Missing receipt');
        view.displayed?.();
        pending=undefined;
        view.note('');
      } else {
        pending=undefined;
        view.note(turn.state==='failed'?'这次未能生成回复。':'');
      }
    } catch (error) {
      if (!current(version)) return;
      if (['DISABLED','UNPAIRED','SHARE_CHANGED','PAGE_BLOCKED','PAGE_CHANGED','NO_ACTIVE_TAB'].includes(error.code)) {
        setPage(null); return;
      }
      if (text!==undefined && !submitReturned && ['PANEL_LIMIT','PANEL_BUSY'].includes(error.code)) view.submissionProblem?.();
      if (error.code==='FRAME_OBSCURED') {
        // A capture can briefly hide the bubble after paint. Poll the same
        // turn once the character is back; this is not a connection failure.
        view.note('');
        pause=300;
      } else if (error.code==='FRAME_IN_USE') {
        view.note('当前对话在网页角色旁。收起网页输入框后可在这里继续。');
        pause=2500;
      } else if (error.code==='PANEL_BUSY') {
        pending=undefined; submittedDraft=undefined;
        view.note('先接收上一条回复，再提交新问题。');
        pause=600;
      } else if (error.code==='PANEL_LIMIT') {
        pending=undefined; submittedDraft=undefined;
        view.note('这次陪读的对话额度已用完。');
      } else {
        view.note('连接暂时中断，会核对刚才的结果。');
        pause=3500;
      }
    } finally {
      if (version===epoch) {
        busy=false;
        if (page.expiresAt<=now()) setPage(null);
        else { enable(); plan(pause); }
      }
    }
  }
  return {setPage, submit:text=>exchange(text), poll:()=>exchange()};
}

// Only the trusted extension document paints these rows. The website receives
// numeric frame dimensions, never a portrait, a sender name or a message.
export function mountMessageThread(doc,call) {
  let pageId, version=0, portraits={};
  function paint(face) {
    const party=face.dataset.chatParty;
    const image=portraits[party];
    face.replaceChildren();
    if (!image) return;
    const pic=doc.createElement('img');
    pic.alt='';pic.draggable=false;
    pic.addEventListener('error',()=>pic.remove(),{once:true});
    pic.src=image;face.append(pic);
  }
  function setPage(next) {
    const id=next?.id;
    if (id===pageId) return;
    pageId=id;
    const epoch=++version;
    const refresh=()=>doc.querySelectorAll('[data-chat-party]').forEach(paint);
    portraits={};refresh();
    if (!id) return;
    void call('panel-avatars',{id}).then(value=>{
      if (epoch!==version || !value) return;
      portraits=value;refresh();
    }).catch(()=>{}); // Optional thumbnails may be missing or the bridge may be older.
  }
  function message(text,party) {
    const node=doc.createElement('div'),face=doc.createElement('span'),body=doc.createElement('div');
    const label=doc.createElement('span'),words=doc.createElement('p');
    node.className='chat-message '+(party==='owner'?'from-me':'from-role');
    face.className='chat-face';face.dataset.chatParty=party;face.setAttribute('aria-hidden','true');paint(face);
    body.className='chat-message-body';
    label.className='chat-sender';label.textContent=party==='owner'?'你':'陪读伙伴';
    words.className='chat-words';words.textContent=text;
    body.append(label,words);node.append(face,body);return node;
  }
  return {message,setPage};
}

export function mountChatHistory(doc,{read,thread,change,invalid}) {
  const el=id=>doc.getElementById(id),history=el('history'),rows=el('history-rows'),toggle=el('history-toggle');
  let epoch=0,trigger;
  function close(focus=true) {
    const wasOpen=!history.hidden;
    epoch++;history.hidden=true;rows.replaceChildren();
    toggle.setAttribute('aria-expanded','false');
    if(wasOpen)change(false);
    if(focus)(trigger?.isConnected && trigger.getClientRects().length ? trigger : toggle).focus({preventScroll:true});
    trigger=undefined;
  }
  async function open(from=toggle) {
    if (!history.hidden) return;
    const revision=++epoch;
    trigger=from;history.hidden=false;toggle.setAttribute('aria-expanded','true');
    rows.textContent='正在读取…';change(true);
    el('history-close').focus({preventScroll:true});
    try {
      const turns=await read();
      if(revision!==epoch) return;
      rows.replaceChildren();
      for(const turn of turns){
        if(turn.question)rows.append(thread.message(turn.question,'owner'));
        if(turn.text)rows.append(thread.message(turn.text,'role'));
      }
      if(!rows.childElementCount)rows.textContent='本页还没有已确认显示的回复。';
      rows.scrollTop=rows.scrollHeight;
    }catch(error){
      if(revision!==epoch)return;
      rows.textContent='暂时读不到本页记录。';
      if(['PAGE_CHANGED','SHARE_CHANGED','DISABLED','UNPAIRED','NO_ACTIVE_TAB'].includes(error.code))invalid();
    }
  }
  toggle.addEventListener('click',()=>void open(toggle));
  el('history-close').addEventListener('click',()=>close());
  return {open,close};
}

const CHAT_SIZES=[
  {width:312,height:234},{width:394,height:322},{width:488,height:408},{width:586,height:492},
];
export function mountChatSize(doc,onChange=()=>{}) {
  let index=1,edited=false;
  const smaller=doc.querySelectorAll('[data-chat-size="smaller"]'),larger=doc.querySelectorAll('[data-chat-size="larger"]');
  function apply(value){
    index=value;
    const size=CHAT_SIZES[index];
    doc.documentElement.style.setProperty('--chat-window-width',size.width+'px');
    doc.documentElement.style.setProperty('--chat-history-height',size.height+'px');
    for(const button of smaller)button.disabled=index===0;
    for(const button of larger)button.disabled=index===CHAT_SIZES.length-1;
    onChange(size);
  }
  function step(delta){
    edited=true;apply(Math.max(0,Math.min(index+delta,CHAT_SIZES.length-1)));
    void globalThis.chrome?.storage?.local?.set({galateaChatSize:index}).catch(()=>{});
  }
  for(const b of smaller)b.addEventListener('click',()=>step(-1));
  for(const b of larger)b.addEventListener('click',()=>step(1));
  apply(index);
  void globalThis.chrome?.storage?.local?.get('galateaChatSize').then(data=>{
    const n=data?.galateaChatSize;
    if(!edited && Number.isInteger(n) && n>=0 && n<CHAT_SIZES.length)apply(n);
  }).catch(()=>{});
  return ()=>CHAT_SIZES[index];
}

export function mountPanelChat(doc,call) {
  const el=id=>doc.getElementById(id);
  const chat=el('panel-chat'), input=el('panel-question'), form=el('panel-form'), log=el('panel-transcript');
  const turns=new Map();
  let enabled=false, revealNextAnswer=false, page;
  const update=()=>{el('panel-send').disabled=!enabled || !input.value.trim();};
  const thread=mountMessageThread(doc,call);
  const review=mountChatHistory(doc,{thread,read:()=>call('panel-history',{id:page?.id}),invalid:()=>panel.setPage(null),change(open){
    el('panel-compose').hidden=open;
    if(!open && page && !doc.hidden)queueMicrotask(()=>void panel.poll());
  }});
  mountChatSize(doc);
  const panel=createPanelChat({call,view:{
    enable(value) {enabled=value;update();},
    reset(on) {if(!on)page=undefined;thread.setPage(on?page:null);review.close(false);
      chat.hidden=!on;doc.body.toggleAttribute('data-chat-open',on);
      revealNextAnswer=false;turns.clear();log.replaceChildren();input.value='';el('panel-chat-status').textContent='';},
    visible:()=>!doc.hidden && !chat.hidden && !el('live-panel').hidden,
    note:msg=>{el('panel-chat-status').textContent=msg;},
    acceptDraft:text=>{if(input.value===text)input.value='';},
    put(turn) {
      let row=turns.get(turn.requestId);
      if (!row) {
        if (turns.size>=6) { const [old] = turns.keys(); for(const node of Object.values(turns.get(old)))node.remove(); turns.delete(old); }
        row={};turns.set(turn.requestId,row);
      }
      if (turn.question && !row.question) {row.question=thread.message(turn.question,'owner');log.append(row.question);}
      if (turn.text && !row.answer) {
        row.answer=thread.message(turn.text,'role');log.append(row.answer);
        if (revealNextAnswer) row.answer.scrollIntoView({block:'nearest'});
        else log.scrollTop=log.scrollHeight;
        revealNextAnswer=false;
      }
    },
    afterPaint:()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))),
    shown(id) {
      const rect=turns.get(id)?.answer?.getBoundingClientRect();
      const box=log.getBoundingClientRect();
      return rect?.width>0 && Math.min(rect.bottom,box.bottom,doc.documentElement.clientHeight)>Math.max(0,rect.top,box.top);
    },
  }});
  form.addEventListener('submit',event=>{event.preventDefault();revealNextAnswer=true;void panel.submit(input.value);});
  input.addEventListener('input',update);
  input.addEventListener('keydown',event=>{
    if (event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229) {
      event.preventDefault(); if (!el('panel-send').disabled) form.requestSubmit();
    }
  });
  doc.addEventListener('visibilitychange',()=>{if (!doc.hidden) void panel.poll();});
  chat.addEventListener('keydown',e=>{if(e.key==='Escape' && !el('history').hidden){e.preventDefault();e.stopPropagation();review.close();}});
  return {...panel,setPage(next){page=next;panel.setPage(next);}};
}
