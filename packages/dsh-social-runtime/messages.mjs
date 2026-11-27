// QQ presentation policy. Long prose may split at paragraph boundaries;
// structured answers keep their layout and casual sentences get short bubbles.
import{expressionAdvice,canTextFallback}from'./expression-delivery.mjs';
import { directText } from './inbound-content.mjs';
const STRUCTURED = /```|~~~|^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|[0-9一二三四五六七八九十]+、|>\s|\|)/m;
export function splitChatText(input, { longForm = false } = {}) {
  const text = String(input).replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  if (STRUCTURED.test(text)) return [text];
  const long = longForm || text.length > 180;
  if (/https?:\/\//i.test(text)) return [long ? text : text.replace(/\n\s*\n/g,'\n')];
  if (long) {
    const paragraphs = text.split(/\n(?:[ \t]*\n)+/);
    if (paragraphs.length <= 3) return paragraphs;
    // Cap the number of messages without discarding or flattening later paragraphs.
    return [...paragraphs.slice(0,2),paragraphs.slice(2).join('\n\n')];
  }
  const lines = text.split('\n').map(line => line.trim()).join('\n');
  const sentences = lines.matchAll(/[。！？!?]*[^\n。！？!?]+[。！？!?]*[”」』’"]*|[。！？!?]+[”」』’"]*/g);
  const parts = [];
  for (const sentence of sentences) {
    // Keep the rest verbatim in the third bubble, including breaks without punctuation.
    if (parts.length === 2) return [...parts, lines.slice(sentence.index).trim()];
    parts.push(sentence[0].trim());
  }
  return parts;
}
export const longRequest = input => /详细说明|详细讲|展开讲|长篇|讲故事|写代码|写一段|完整分析|列出步骤|逐步说明|代码示例/.test(String(input));

// Short factual answers and verbatim requests can look exactly like small talk on the wire.
// Consult the inputs of this turn (or the actual message chosen for a proactive reply).
function casualBubbleEndings(turn, text) {
  if (!turn || text.length > 180 || !text.includes('。') || STRUCTURED.test(text) ||
      /https?:\/\/|[`"：:]|(?:“[^”]*|「[^」]*|『[^』]*|‘[^’]*|《[^》]*)。/u.test(text)) return false;
  if (turn.activity || turn.internalVideo || turn.readingFocus || turn.reminderReceipt || turn.songRequest ||
      turn.collectionUsed || turn.animeAsk || turn.musicAsk || turn.animeFrameSubmitted || turn.musicRecognitionSubmitted) return false;
  if (turn.proactive && turn.intent?.basis !== 'conversation') return false;
  const sources = turn.proactive
    ? turn.visible?.filter(row => row.id === turn.intent.replyTo)
    : turn.sources?.length ? turn.sources : [turn.source];
  if (!sources?.length || !sources.every(Boolean)) return false;
  const request = sources.map(directText).join('\n');
  return Boolean(request.trim()) && !request.includes(text.trim()) && !longRequest(request) &&
    !/资料|查[查一下看证询找]|搜[搜一下索]|来源|考据|出处|解释|定义|翻译|分析|说明|论证|原文|原样|逐字|照抄|复述|标点|句号|格式|正式|书面|代码|命令|https?:\/\//u.test(request);
}

export function bubblePlan(plan, options = {}) {
  const faces = [];
  const text = plan.segments.map(s => s.kind === 'text' ? s.text : `\uE000${faces.push(s)-1}\uE001`).join('');
  return splitChatText(text, options).map(value => {
    const segments=[];let cursor=0;
    for(const match of value.matchAll(/\uE000(\d+)\uE001/g)) {
      if(match.index>cursor)segments.push({kind:'text',text:value.slice(cursor,match.index)});
      if(faces[+match[1]])segments.push(faces[+match[1]]);
      cursor=match.index+match[0].length;
    }
    if(cursor<value.length)segments.push({kind:'text',text:value.slice(cursor)});
    return segments;
  }).filter(s=>s.length);
}
export async function sendSocialText(rt, chat, text) {
  const bridge=rt.bridge,key=chat.ref.key,cfg=bridge.opts.config;
  if(rt.closed||bridge.stopped||!cfg.enabled||(bridge.mutedUntil?.get(key)??0)>Date.now())return;
  // Keep the upstream transport's existing size handling for oversized essays.
  if(text.length>3500&&rt.upstreamSendText)return rt.upstreamSendText(chat,text);
  const turn=rt.active.get(key),plan=await bridge.planOutbound(chat,text);
  if(turn&&rt.active.get(key)!==turn)return;
  const source=rt.active.get(key)?.source;
  if(expressionAdvice(rt,rt.active.get(key))?.mode==='meme'&&rt.continuity?.enabled('memeOnlyEnabled')!==false&&plan.images.length&&!rt.active.get(key)?.voice?.forced){
    try{await bridge.sendImagePath(chat,plan.images[0]);}catch(error){if(!canTextFallback(rt.active.get(key)))return;}
    if(chat.socialImageSent){bridge.noteReplyMemeState?.(key,true);return;}
    if(!canTextFallback(rt.active.get(key)))return;
    plan.images=[]; // Only a failure before submitting to QQ falls back once.
  }
  const bubbles=turn?.intentContext?.focus&&plan.segments.length?[plan.segments]:bubblePlan(plan,{longForm:longRequest(source?.text)});
  const casual = casualBubbleEndings(turn, text);
  for(let index=0;index<bubbles.length;index++) {
    if(rt.closed||bridge.stopped||!cfg.enabled||rt.active.get(key)!==turn)return;
    const message=[];
    const pending=rt.active.get(key),quote=pending?.proactive?pending.intent?.quoteMessageId:cfg.replyAsQuote?chat.lastReplyId:null;
    if(index===0&&quote)message.push({type:'reply',data:{id:quote}});
    const bubble = bubbles[index];
    const brief = casual && bubble.reduce((length, part) => length + (part.text?.length ?? 1), 0) <= 72;
    for (const part of bubble) {
      if (part.kind === 'text') {
        const value = brief && part === bubble.at(-1) ? part.text.replace(/(\p{Script=Han})。$/u, '$1') : part.text;
        message.push({type:'text',data:{text:value}});
      } else message.push({type:'face',data:{id:part.id}});
    }
    if(!await bridge.sendSegments(chat,message))return;
    if(index<bubbles.length-1)await new Promise(resolve=>setTimeout(resolve,Math.min(1200,Math.max(550,Number(cfg.sendIntervalMs)||800))));
  }
  for(const file of plan.images) {
    if(rt.closed||bridge.stopped||!cfg.enabled||rt.active.get(key)!==turn)return;
    await bridge.sendImagePath(chat,file);
  }
  bridge.noteReplyMemeState?.(key,plan.images.length>0||plan.segments.some(s=>s.kind==='face'));
}
