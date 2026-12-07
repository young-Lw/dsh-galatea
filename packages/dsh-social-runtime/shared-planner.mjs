import {canUseConnection,taskChat,taskPolicy} from './reminder-delivery.mjs';

export const publicHandoffCard='你是和对方约下午茶的朋友，喜欢靠窗坐，爱吃酸一点的柠檬挞。说自己的感受时用“我”，熟人聊天，一两句就够。对方赶着问时间就先告诉他几点。喜好只在自然时提。';
const actorFor=(rt,cfg)=>({account:rt.identity.botQQ,owner:cfg.peerQQ,scope:'private:'+cfg.peerQQ});
const number=s=>{
  if(/^\d+$/.test(s))return Number(s);
  const digits='零一二三四五六七八九';
  const [a,b]=s.replaceAll('两','二').split('十');
  if(!/^(?:[零一二三四五六七八九]|[一二三四五]?十[一二三四五六七八九]?)$/.test(s.replaceAll('两','二')))return -1;
  return b===undefined?digits.indexOf(a):(a?digits.indexOf(a):1)*10+(b?digits.indexOf(b):0);
};
// Only a direct request naming the selected, one-off entry may change its clock.
// An ambiguous question, quoted example or extra date/recurrence needs clarification.
function requestedClock(words,title,oldTime,aliases){
  const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const clock='(上午|早上|中午|下午|傍晚|晚上|凌晨)?\\s*([零一二两三四五六七八九十\\d]{1,3})(?:[:：]([0-5]\\d)|[点时](?:(半)|([零一二两三四五六七八九十\\d]{1,3})分)?)';
  const vocative=aliases?.length?'(?:(?:'+aliases.map(escape).join('|')+')[，,]\\s*)?':'';
  const re=new RegExp('^'+vocative+'(?:请|麻烦)?(?:你)?(?:帮我)?(?:把|将)?'+escape(title)+'(?:的时间)?(?:改到|改成|改为|调到|移到|挪到|推迟到|提前到)\\s*'+clock+'[吧啦呀了。！!\\s]*$','u');
  const m=re.exec(words.trim());
  if(!m || /别|不|假设|比如|如果|说过|举例/u.test(words))return null;
  let h=number(m[2]);const min=m[3]?Number(m[3]):m[4]?30:m[5]?number(m[5]):0;
  if(h<0||h>23||min<0||min>59)return null;
  if(m[1] && h<=12){
    if(h<12&&['下午','傍晚','晚上'].includes(m[1]))h+=12;
    if(h===12&&m[1]==='凌晨')h=0;
  }else if(!m[1] && !m[3] && h>0 && h<12){
    if(Number(oldTime.slice(0,2))>=12)h+=12;
  }
  return [h,min].map(n=>String(n).padStart(2,'0')).join(':');
}
export function sharedPlannerContext(rt,cfg,words){
  const actor=actorFor(rt,cfg);
  const task=rt.reminders.list(actor).find(t=>t.id===cfg.taskId&&t.status==='active'&&t.schedule.kind==='once');
  if(!task || taskPolicy(rt,task,taskChat(task)))throw Error('shared-task-unavailable');
  const {time,date,timeZone}=task.schedule;
  const clock=requestedClock(words,task.text,time,rt.identity.botAliases);
  const edit=clock&&clock!==time?{...task.schedule,time:clock}:null;
  return {actor,task,edit,material:{公开测试角色卡:publicHandoffCard,共享手账:{事项:task.text,日期:date,时间:time,时区:timeZone},
    本轮操作:edit?'将把这一项改到 '+clock+'。写给对方的回信仅在手账保存成功后送出。':'本轮只读。按这份手账回答。对方要求其他改动时，说明还需要确认。'}};
}

export function commitSharedReply(rt,cfg,context,payload){
  const {actor,task,edit}=context;
  if(taskPolicy(rt,task,taskChat(task)))return {status:'cancelled'};
  return rt.reminders.edit(actor.account,task.id,task.revision,'reschedule',{schedule:edit},actor,
    {run:cfg.run,input:payload.inputIds[0],payload});
}

// The task edit and the unsent answer commit in the same SQLite transaction.
// Only ready -> sending can enter QQ. An interrupted wire attempt stays uncertain.
export async function deliverSharedReply(rt,cfg,turn,chat,current,record){
  const actor=actorFor(rt,cfg), {input,payload,state}=turn;
  if(rt.closed||rt.bridge.stopped)return;
  const move=(from,to,receipt)=>rt.reminders.advanceHandoff(actor,cfg.run,input,from,to,receipt);
  if(state==='sending'){move('sending','unconfirmed');record(payload,'unconfirmed');return;}
  if(!current()){if(move('ready','cancelled'))record(payload,'cancelled');return;}
  if(!move('ready','sending'))return;
  let receipt='';
  try{
    chat.socialLastSentMessageId='';
    if(await rt.bridge.sendSegments(chat,[{type:'text',data:{text:payload.answer}}],current)&&!rt.bridge.opts.config.dryRun)
      receipt=String(chat.socialLastSentMessageId||'');
  }finally{
    const ok=/^-?\d{1,24}$/.test(receipt);
    move('sending',ok?'delivered':'unconfirmed',ok?receipt:null);
    record(payload,ok?'delivered':'unconfirmed',ok?receipt:undefined);
  }
}

export async function recoverSharedReply(rt,cfg,stillBound,record){
  if(!cfg?.taskId||!canUseConnection(rt))return;
  const key='private:'+cfg.peerQQ;
  if(rt.active.has(key))return;
  const turn=rt.reminders.pendingHandoff(actorFor(rt,cfg),cfg.run,cfg.taskId)[0];
  if(!turn)return;
  const recent=rt.store.recent(key,200);
  const sources=turn.payload.inputIds.map(id=>recent.find(r=>r.direction==='in'&&r.qq===cfg.peerQQ&&r.messageId===id));
  const pending={source:sources.at(-1),sources:sources.filter(Boolean),controller:new AbortController(),manualHandoff:true,urgent:true};
  rt.active.set(key,pending);
  try{
    const chat=await rt.bridge.ensureChat({key,kind:'private',id:cfg.peerQQ});
    const task=rt.reminders.list(actorFor(rt,cfg)).find(t=>t.id===cfg.taskId);
    const current=()=>task&&!taskPolicy(rt,task,taskChat(task))&&canUseConnection(rt)&&stillBound()&&!pending.controller.signal.aborted&&sources.every(s=>s&&!rt.isWithdrawnQQSource(key,s.messageId,s))&&
      (turn.payload.historyIds??[]).every(id=>!rt.isWithdrawnQQSource(key,id));
    await deliverSharedReply(rt,cfg,turn,chat,current,record);
  }finally{if(rt.active.get(key)===pending)rt.active.delete(key);rt.pump(key);}
}
