// Temporal transport grouping only. Topic, emotion and image/text meaning belong to the model.
const bounded=(v,a,b,f)=>Number.isFinite(v)?Math.max(a,Math.min(b,v)):f;
export function conversationConfig(value={}){return{enabled:value.enabled===true,baseMs:bounded(value.quietBaseMs,0,2000,0),waitMs:bounded(value.modelWaitMs,0,2000,2000),burstMs:bounded(value.maxBurstMs,15000,60000,45000),messages:16,chars:6000,images:4};}
export function quietWindow(_events,_qq,cfg){return cfg.baseMs;}
export const FORCE_REPLY_PROTOCOL='[程序等待已经结束，必须回应] 不再等待，也不返回__WAIT__或__SKIP__。依据现有消息自然回应；信息不足就问一句具体的澄清问题，不猜测没说出的部分，不解释程序或超时。';
export function turnPacket(source,text,blocks=[],parts=[],now=Date.now()){
 const images=blocks.filter(b=>b.type==='image');
 const body=(source.media?.images||images.length)?String(text).replace(/\[图片:\s*[^\]]*\](?:（[^）]*）)?/g,images.length?'[图片已附在本消息下]':'[图片未能加载，不能凭空描述]'):String(text);
 return{source,text:body.slice(0,6000),truncated:body.length>6000,blocks:images.slice(0,4),parts:parts.slice(0,4),imageOrigins:source.media?.imageOrigins??{},readyAt:now};
}
export function canJoinTurn(job,packet,cfg){return !job.proactive&&Array.isArray(job.packets)&&job.source?.qq===packet.source?.qq&&job.packets.length<cfg.messages&&job.packets.reduce((n,p)=>n+p.text.length,0)+packet.text.length<=cfg.chars;}
export function addTurnPacket(job,packet,cfg,events,now=Date.now()){
 const packets=job.packets??=[];const existing=packets.findIndex(p=>p.source.id===packet.source.id);if(existing>=0)packets[existing]=packet;else packets.push(packet);
 packets.sort((a,b)=>(a.source.at??a.source.receivedAt)-(b.source.at??b.source.receivedAt)||a.source.seq-b.source.seq);let left=cfg.images;
 for(const p of packets){p.imageTotal=Math.max(p.source.media?.images??0,p.blocks.length);p.blocks=p.blocks.slice(0,left);p.parts=p.parts.slice(0,left);left-=p.blocks.length;}
 job.sources=packets.map(p=>p.source);job.source=job.sources.at(-1);job.text=packets.map(p=>p.text).join('\n');job.hasVoice=job.sources.some(e=>e.voice);
 const first=Math.min(...job.sources.map(e=>e.receivedAt??now)),last=Math.max(...job.sources.map(e=>e.receivedAt??now));
 const quiet=quietWindow(events,job.source.qq,cfg);job.collection={first,last,quietMs:quiet,due:Math.min(first+cfg.burstMs,last+quiet)};
 if(packet.blocks.length)job.collection.due=Math.max(job.collection.due,packet.readyAt);
 return job;
}
export function turnBundle(job){
 const blocks=[],parts=[],messages=[];let imageNumber=0;
 for(const p of job.packets??[]){const e=p.source,attached=[];for(const[i,block]of p.blocks.entries()){const n=++imageNumber;attached.push(n);blocks.push({type:'text',text:`[附图${n}，对应消息${e.id}，外层发言者QQ${e.qq}${p.imageOrigins?.[i]?'；'+p.imageOrigins[i]:''}]`},block);}parts.push(...p.parts);
  messages.push({id:e.id,qq:e.qq,time:new Date(e.at??e.receivedAt).toLocaleTimeString('en-GB',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit',second:'2-digit'}),text:p.text,...(p.truncated?{textTruncated:true}:{}),...(e.replyToMessageId?{replyToQQMessageId:e.replyToMessageId}:{}),...(attached.length?{images:attached}:{}),...(p.imageTotal>attached.length?{unavailableImages:p.imageTotal-attached.length}:{})});
 }
 return{text:JSON.stringify({messages}),blocks,parts,images:imageNumber};
}
export const CONVERSATION_PROTOCOL='本轮是一批保留ID/时间/引用/图号的QQ消息，分段不等于话题边界，时间相邻也不证明同一话题。结合发言者、上下文、引用和实际附图，自行判断续句、转折、新话题，以及图片是信息、情绪辅助还是独立内容；回应重点，不必逐条点评或硬合并。只有实际附图才算看到了。意思已经足够完整就直接自然回答；若明显只是没说完的起头，可以只回__WAIT__，程序最多短等两秒接续句。程序说明等待已结束时，必须按已有内容回复，信息不足就自然询问，不再返回等待或沉默。正常已回答后的纯辅助表情等无需回应仍可只回__SKIP__。这两个控制词不能夹带台词或影响块。';

// A small replacement inside an otherwise repeated message is a reason to
// reconsider both inputs together, never evidence to delete the older one.
export function looksLikeEdit(before,after){
  const a=Array.from(before.trim()), b=Array.from(after.trim());
  const n=Math.min(a.length,b.length);
  if(n<12 || Math.abs(a.length-b.length)>4)return false;
  let head=0,tail=0;
  while(head<n && a[head]===b[head])head++;
  while(head+tail<n && a.at(-1-tail)===b.at(-1-tail))tail++;
  return head>=4 && tail>=2 && head+tail<n && head+tail>=Math.max(a.length,b.length)*0.8;
}
