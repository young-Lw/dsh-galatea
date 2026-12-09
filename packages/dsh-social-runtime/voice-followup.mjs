import { directText, isForwarded } from './inbound-content.mjs';
import { automaticHistoryRow } from './context.mjs';
import { unavailableQQSources } from './user-collections.mjs';
import { voiceChoice } from './reply-timing.mjs';
import { resolveVoiceLanguage } from './voice-language.mjs';

const names = {zh: /中文|汉语|普通话/u, ja: /日语|日文|日本語/u, en: /英语|英文/u};
const languages = text => Object.keys(names).filter(lang => names[lang].test(text));
const shortVersion = /^(?:那|那么)?(?:中文|汉语|普通话|日语|日文|日本語|英语|英文)(?:的|那条|那句|版|版本)?呢[呀啊吗嘛？?！!。\s]*$/u;

const resend = /^(?:那|那么)?(?:你|请|麻烦|帮我|给我|再)*(?:补发|补念|补读|再念|再读)(?:一下|给我)?(?:刚才|之前|答应的|说好的|欠的|那句|那条|那段|的|中文|汉语|普通话|日语|日文|英语|英文|语音|给我听|听听|呗|吧|呀|啊|好吗|吗|[？?！!。\s])+$/u;
const promise = /补发|补念|再念|再读|念给|读给|挂在账上|在心里过|练顺|还惦记|还欠|没发出去|还没.{0,6}(?:发|念)/u;
const receipt = row => /^-?\d+$/.test(row.messageId);
function asksVoice(row, lang) {
  const text = directText(row);
  return languages(text).includes(lang) && voiceChoice({text,enabled:true,chance:0}).reason === 'requested';
}

// Keep only a source pointer for completed promises. The sentence itself is
// always read from this private chat, subject to the current history boundary.
function promisedLine(rt, job, source, lang) {
  const key = job.chat.ref.key;
  if (key !== 'private:'+source.qq || isForwarded(source)) return null;
  const before = rt.store.recent(key,200).filter(row => row.seq < source.seq);
  const lastInput = before.findLastIndex(row => row.direction === 'in');
  const adjacent = before.slice(lastInput+1);
  const botRows = adjacent.filter(row=>row.direction==='out' && row.qq===rt.store.botQQ && receipt(row));
  const offer = botRows.map(row=>row.text).join('\n');
  const latest = botRows.at(-1);
  if (latest?.segments?.some(seg=>seg.type==='record' && seg.data?.promiseSource && seg.data.language===lang))
    return {use:false,reason:'promise-delivered'};
  if (!promise.test(offer) || !names[lang].test(offer) ||
      source.replyToMessageId && !adjacent.some(row=>row.messageId===source.replyToMessageId)) return null;
  // A later request can schedule the same language again and receive just the
  // other language. Locate the turn containing actual words to read.
  const targetText = row => row.direction==='out' && row.qq===rt.store.botQQ && receipt(row) &&
    row.segments?.length && row.segments.every(seg=>seg.type==='text') && row.text?.trim() &&
    row.text.length<=155 && resolveVoiceLanguage(row.text)===lang && !/[<>]|https?:\/\//.test(row.text);
  const repliesTo = new Set(before.filter(targetText).map(row=>row.replyToMessageId));
  const quoted = botRows.flatMap(row=>Array.from(String(row.text).matchAll(/[「“]([^」”\n]{1,155})[」”]/gu),
    match=>({row,text:match[1]}))).filter(q=>resolveVoiceLanguage(q.text)===lang && !/[<>]|https?:\/\//.test(q.text));
  if (quoted.length>1) return null;
  const request = quoted[0]?.row ?? before.findLast(row => row.direction === 'in' && row.qq === source.qq &&
    asksVoice(row, lang) && repliesTo.has(row.messageId));
  if (!request) return null;
  const turn = before.filter(row=>row.seq>=request.seq);
  const boundary = rt.store.contextBoundary?.(key);
  const revoked = unavailableQQSources(rt.store.root,rt.store.botQQ,key,turn);
  const usable = row => row.channel === 'qq' && !row.private && !row.hidden && !row.confidential &&
    !isForwarded(row) && automaticHistoryRow(row,boundary) && !rt.recallActions?.withdrawn(key,row) &&
    !revoked.has(String(row.messageId)) && !rt.store.corrections?.history?.(key,row,[source.qq]);
  if (rt.store.corrections?.unavailable || !usable(request) || !adjacent.every(usable)) return null;
  const replies = turn.filter(row=>row.direction==='out' && row.qq===rt.store.botQQ && receipt(row) &&
    row.replyToMessageId===request.messageId);
  if (!replies.every(usable)) return null;
  const line = quoted.length ? {...request,text:quoted[0].text} : replies.findLast(targetText);
  if (!line) return null;
  const delivered = turn.some(row=>row.direction==='out' && receipt(row) &&
    row.segments?.some(seg=>seg.type==='record' && (seg.data?.promiseSource===line.messageId ||
      seg.data?.transcript?.trim()===line.text.trim())));
  if (delivered || rt.behavior(key).spokenPromises?.[lang]?.source===line.messageId)
    return {use:false,reason:'promise-delivered'};
  return {use:true,forced:true,reason:'promised-line',language:lang,line:line.text.trim(),
    sourceId:line.messageId,requestSeq:request.seq};
}

export function settledVoiceLanguages(rt,key) {
  const completed = rt.behavior(key).spokenPromises;
  if (!completed) return [];
  const rows = rt.store.recent(key,200), boundary=rt.store.contextBoundary?.(key);
  return Object.keys(names).filter(lang => completed[lang] && completed[lang].requestSeq>(boundary?.seq??0) &&
    !rows.some(row=>row.direction==='in' && row.seq>completed[lang].through && asksVoice(row,lang)));
}

export function staleVoicePromise(text, settled) {
  return settled.some(lang=>names[lang].test(text)) && promise.test(text);
}

export function promisedLineCurrent(rt,chat,pending) {
  const selected=pending.voice;
  if (selected?.reason!=='promised-line') return true;
  const current=promisedLine(rt,{chat},pending.source,selected.language);
  return current?.sourceId===selected.sourceId && current.line===selected.line;
}

// A receipt belongs to the request it answered. Follow only the adjacent
// exchange in this scope, including old receipts that predate language labels.
function missingVersion(rt, job, source, lang) {
  const key = job.chat.ref.key;
  const rows = rt.store.recent(key,200).filter(row => row.seq < source.seq);
  const at = rows.findLastIndex(row => row.direction === 'in');
  const request = rows[at];
  if (!request || request.qq !== source.qq || source.replyToMessageId &&
      !rows.slice(at+1).some(row => row.messageId === source.replyToMessageId)) return false;
  const age = (source.receivedAt ?? source.at) - (request.receivedAt ?? request.at);
  if (!(age >= 0 && age <= 30*60000)) return false;
  const turn = rows.slice(at);
  const boundary = rt.store.contextBoundary?.(key);
  if (turn.some(row => row.channel !== 'qq' || row.private || row.confidential || row.hidden ||
      isForwarded(row) || !automaticHistoryRow(row,boundary) || rt.recallActions?.withdrawn(key,row) ||
      rt.store.corrections?.history?.(key,row,[source.qq])) || rt.store.corrections?.unavailable ||
      unavailableQQSources(rt.store.root,rt.store.botQQ,key,turn).size) return false;
  const prior = directText(request);
  if (!voiceChoice({text:prior,enabled:true,chance:0}).forced || !languages(prior).includes(lang)) return false;
  const sentLanguages = [];
  for (const row of turn.slice(1)) {
    if (row.direction !== 'out' || row.qq !== rt.store.botQQ || !/^-?\d+$/.test(row.messageId) ||
        row.replyToMessageId !== request.messageId) return false;
    for (const segment of row.segments ?? []) {
      if (segment.type !== 'record') continue;
      const {language,transcript} = segment.data ?? {};
      if (language) {
        if (!Object.hasOwn(names,language)) return false;
        sentLanguages.push(language);
      } else {
        if (!/\p{L}/u.test(transcript ?? '') || /^\s*\[.*\]\s*$/u.test(transcript)) return false;
        sentLanguages.push(resolveVoiceLanguage(transcript));
      }
    }
  }
  return sentLanguages.length > 0 && !sentLanguages.includes(lang);
}

export function qqVoiceChoice(rt,job,options) {
  if (job.proactive) return voiceChoice({...options,proactive:true,source:{id:job.chat.ref.key+':'+(job.socialSlot?.id??options.now??Date.now())}});
  const sources = job.sources ?? [job.source];
  const words = sources.map(directText).join('\n');
  const choice = voiceChoice({...options,text:words,source:{...job.source,voice:Boolean(job.hasVoice ?? job.source?.voice)}});
  if (!job.internalVideo && options.enabled && choice.reason!=='text-requested' && sources.length===1 &&
      resend.test(words.trim()) && languages(words).length===1) {
    return promisedLine(rt,job,sources[0],languages(words)[0]) ?? {use:false,reason:'unresolved-promise'};
  }
  if (choice.reason === 'requested') {
    const langs = languages(words).filter(lang =>
      new RegExp('(?:'+names[lang].source+')(?:的)?语音|(?:用|换成)(?:'+names[lang].source+')(?:来)?(?:说|读|念|回)').test(words));
    return langs.length === 1 ? {...choice,language:langs[0]} : choice;
  }
  if (!options.enabled || choice.forced || choice.reason === 'text-requested' || job.proactive || job.internalVideo) return choice;
  const spoken = sources.filter(row => directText(row).trim() && !/^\s*\[(?:图片|表情)\]\s*$/.test(directText(row)));
  if (spoken.length !== 1 || !shortVersion.test(directText(spoken[0]).trim())) return choice;
  const source = spoken[0], lang = languages(directText(source))[0];
  if (sources.every(row => row?.direction === 'in' && row.channel === 'qq' && row.qq === source.qq && !isForwarded(row)) &&
      missingVersion(rt,job,source,lang)) return {use:true,forced:true,reason:'missing-voice-language',language:lang};
  return {use:false,reason:'text'};
}
