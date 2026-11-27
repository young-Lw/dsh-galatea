import {createPanelChat,mountMessageThread,mountChatHistory,mountChatSize} from './panel-chat.mjs';
import {createFrameExpression} from './frame-expression.mjs';

const el = id => document.getElementById(id);
const main = el('conversation'), input = el('panel-question'), bubble = el('reply-bubble');
const latest = el('latest'), history = el('history'), notice = el('notice');
let binding, page, enabled = false, answerId, chatSize;
let facePort, lastFailedId;
const faces=createFrameExpression(face=>facePort?.postMessage(face));
const update = () => { el('panel-send').disabled = !enabled || !input.value.trim(); };
function tellParent(type, fields = {}) {
  if (binding) parent.postMessage({type,...fields},binding.origin);
}
function resize() {
  if (!main.hidden && chatSize) {
    const review=!history.hidden;
    tellParent('galatea-frame-size',{width:chatSize.width,review,
      height:review ? chatSize.height+12 : Math.ceil(main.getBoundingClientRect().height)});
  }
}
new ResizeObserver(resize).observe(main);
mountChatSize(document,size=>{chatSize=size;resize();});
async function call(op, request = {}) {
  if (!binding) throw Error('Closed');
  const type = op.startsWith('panel-') ? 'galatea-live-'+op : 'galatea-'+op;
  const result = await chrome.runtime.sendMessage({type,...request,id:binding.id,cap:binding.cap});
  if (!result?.ok) throw Object.assign(Error('Unavailable'),{code:result?.code});
  return result.value;
}
function reset(on) {
  faces.idle();lastFailedId=undefined;
  if (!on) {facePort?.close();facePort=undefined;page=undefined;}
  main.hidden = !on;
  thread.setPage(on?page:null);
  review.close(false);
  latest.hidden=true;
  input.value = bubble.textContent = notice.textContent = '';
  answerId = undefined;
}
const thread=mountMessageThread(document,call);
const review=mountChatHistory(document,{thread,read:()=>call('frame-history'),invalid:()=>panel.setPage(null),change(open){
  el('inline-compose').hidden=open;latest.hidden=open || !answerId;
  bubble.setAttribute('aria-expanded',String(open));resize();
  if(!open && page) void panel.poll();
}});
const panel = createPanelChat({call,view:{
  enable(value) {enabled=value;update();},
  reset,
  visible:() => !document.hidden && !main.hidden,
  note:message => {notice.textContent=message;},
  submitted:()=>faces.idle(),
  displayed:()=>faces.result('delight'),
  submissionProblem:()=>faces.result('wry'),
  acceptDraft:text => {if(input.value===text) input.value='';},
  put(turn) {
    if (turn.state==='failed' && turn.requestId!==lastFailedId) {
      lastFailedId=turn.requestId;faces.result('wry');
    }
    if (!turn.text) return;
    if (answerId!==turn.requestId) {
      bubble.textContent=turn.text;
      bubble.scrollTop=0;
      answerId=turn.requestId;
    }
    latest.hidden=!history.hidden;
  },
  afterPaint:() => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve))),
  shown(id) {
    const rect=bubble.getBoundingClientRect();
    return answerId===id && !latest.hidden && rect.width>0 && Math.min(innerHeight,rect.bottom)>Math.max(0,rect.top);
  },
}});

// Only a top document paired by the background can initialize this shell.
// No conversation data or mount capability is ever posted to the website.
window.addEventListener('message',async event=>{
  if (parent===window || event.source!==parent || !event.data) return;
  if (event.data.type==='galatea-frame-expression-port') {
    const port=event.ports[0];
    if (!port) return;
    if (!page || !binding || event.data.cap!==binding.cap || event.origin!==binding.origin) {port.close();return;}
    facePort?.close();facePort=port;facePort.postMessage(faces.current());return;
  }
  if (binding || event.data.type!=='galatea-frame-init') return;
  const {id,cap}=event.data;
  if (!/^[a-f0-9]{8}$/.test(id) || !/^[a-f0-9-]{36}$/.test(cap)) return;
  const origin=location.ancestorOrigins?.[0];
  if (!origin?.startsWith('https://')) return;
  const attempt={id,cap,origin};
  binding=attempt;
  try {
    const active=await call('frame-open');
    if (binding!==attempt || active?.id!==id) return;
    page=active;
    panel.setPage(active);
    resize();
    input.focus({preventScroll:true});
  } catch { if (binding===attempt) binding=undefined; }
});

bubble.addEventListener('dblclick',()=>void review.open(bubble));
bubble.addEventListener('keydown',e=>{if(e.key==='Enter' || e.key===' '){e.preventDefault();void review.open(bubble);}});
el('close').addEventListener('click',()=>tellParent('galatea-frame-close'));
window.addEventListener('keydown',e=>{
  if (e.key==='Escape' && !e.isComposing) {
    if (history.hidden) tellParent('galatea-frame-close');
    else review.close();
  }
});
input.addEventListener('input',e=>{
  update();if(e.isTrusted) {
    if (input.value || e.isComposing) faces.edit(e.isComposing);else faces.stopTyping();
  }
});
input.addEventListener('compositionstart',e=>{if(e.isTrusted)faces.edit(true);});
input.addEventListener('compositionupdate',e=>{if(e.isTrusted)faces.edit(true);});
input.addEventListener('compositionend',e=>{if(e.isTrusted){if(input.value)faces.edit();else faces.stopTyping();}});
input.addEventListener('blur',faces.stopTyping);
input.addEventListener('keydown',e=>{
  if(e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229){
    e.preventDefault();
    if(!el('panel-send').disabled) el('panel-form').requestSubmit();
  }
});
el('panel-form').addEventListener('submit',e=>{
  e.preventDefault();
  if (!history.hidden) return;
  void panel.submit(input.value);
});
window.addEventListener('pagehide',()=>{panel.setPage(null);binding=undefined;});
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) faces.idle();
  else if (page) void panel.poll();
});
