import {roll} from './expansion-common.mjs';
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

// Rebuild from the same visible journal after restart. No second copy of a
// conversation, and no lasting ban on a language, person or reminder.
const speech = /语音|发音|尾音|补念|补发.{0,8}(?:句|声音)|声音.{0,8}(?:发|出不|发不|听)|(?:念|读).{0,6}给|(?:那句|练).{0,6}(?:日语|中文|英文|日文|英语)/u;
const follow = /尾巴.{0,6}飘|练.{0,6}(?:句|念|发音)|(?:那句|那条).{0,10}(?:练|飘|念|听)|(?:练|念).{0,8}那句|(?:语音|声音|通道).{0,8}(?:设置|排查|调|卡|没|开)|设置.{0,14}(?:没声|出声)|说话的事/u;
// A practice anecdote is a separate opportunity from asking for a receipt.
const practice = /练(?:什么|.{0,8}(?:念|读|发音|句|口语|两遍|几遍|一遍))|(?:念|读|跟读).{0,5}(?:遍|次)|(?:句|发音|口语).{0,6}练/u;
const nag = /设置|排查|通道|催|修好|修了|有没有听|听(?:到|完|过|见|了|着)|收到|再发|重发|发不|发过|补给|忘了|兑现|欠|还账/u;
function practiceChances(rt,key,voices,episodes,used){
  const strength=Math.max(0,Math.min(1,rt.cfg?.controls?.curiosityStrength??.45));
  const ranked=rt.selfMemory?.rank?.()??[];
  const chances=new Map();
  for(const [lang,state] of voices){
    const episode=episodes.get(lang);
    if(!episode||!['waiting','heard'].includes(state))continue;
    const interest=ranked.reduce((best,{topic,weight})=>
      topic?.length>=2 && (episode.text.includes(topic)||names[lang]?.test(topic))
        ? Math.max(best,Math.min(1,weight||0)):best,0);
    // One reproducible draw per request, language and phase. The motive,
    // phrasing and polling frequency cannot buy additional attempts.
    const chance=strength*(.2+.2*interest);
    const draw=roll(String(rt.life?.data?.seed??'practice-v1'),JSON.stringify([key,episode.id,lang,state]));
    chances.set(lang,{chance,draw,used:used.has(lang),allowed:!used.has(lang)&&draw<chance});
  }
  return chances;
}
const feedback = /听(?:到|完|过|见|着|了|听)|有没有听|听感|听.{0,6}(?:怎么样|如何)|发音.{0,6}(?:怎么样|如何)|尾音.{0,5}吗/u;
const stopWords = /(?:不(?:用|必)再?|别再?|不要再?)(?:纠结|惦记|提起?|说|聊|问|催|管)(?:了|啦)?([^，。！？!?\n]{0,22})/u;
const ack = /^(?:嗯|好|已经|我|刚才|刚|都|这次|，|,|\s)*(?:听到了?|听见了?|听完了?|听过了?|听了|收到了)(?:[呀啦啊哦呢哈的哇！!，。,.\s]|$)/u;
const request = /(?:发|来|给|补|重|说|读|念|试|换).{0,12}(?:语音|日语|日文|中文|英文|英语)|(?:语音|日语|日文|中文|英文|英语).{0,8}(?:发|念|读|来一句)/u;
function recordingLanguages(segment) {
  const {language,transcript=''}=segment.data??{};
  const result=new Set([language || resolveVoiceLanguage(transcript)]);
  // The engine labels a mixed message by the lead-in language.
  if (/[ぁ-ヿ]{2}/u.test(transcript)) result.add('ja');
  return result;
}

export function privateTopics(rt,key,tail,boundary,now) {
  if (!key.startsWith('private:') || rt.store.corrections?.unavailable) return;
  const peer=key.slice(8), bot=rt.store.botQQ;
  const recent=tail.filter(r=>r.channel==='qq' && r.at<=now && now-r.at<7*86400000 &&
    r.qq===(r.direction==='in'?peer:bot) && receipt(r) && automaticHistoryRow(r,boundary));
  const withdrawn=unavailableQQSources(rt.store.root,bot,key,recent);
  const episodes=new Map(),used=new Set();
  const closed=new Set(), voices=new Map(), ended=new Set(), voiceInputs=new Map();
  let lastVoice=0, latest=[], prior;
  for(const row of recent){
    if(row.hidden || row.private || row.confidential || isForwarded(row) || withdrawn.has(row.messageId) ||
       rt.recallActions?.withdrawn(key,row) || rt.store.corrections?.history?.(key,row,[peer])) continue;
    const incoming=row.direction==='in', text=incoming?directText(row):row.text??'';
    const langs=languages(text), related=speech.test(text)||follow.test(text);
    const nearby=lastVoice && row.seq-lastVoice<=5;
    if(incoming){
      const stop=stopWords.exec(text);
      if(stop){
        const topic=stop[1].replace(/^(?:一下|那个|这个|那件|这件)/u,'').replace(/(?:的事(?:情)?|这件事|了|啦|吧|呀)+$/u,'').trim();
        const implicit=!topic || /^(?:这个|那个|话题|事情|这事|那事|这个话题|那个话题)$/u.test(topic);
        if(!implicit && topic.length>=2 && !/^(?:说话|语音|日语|日文|中文|英语|英文)$/u.test(topic))
          closed.add(topic);
        // An explicit quote identifies the subject even when the user just
        // says "don't bring it up again". Never mute all other anchors.
        const target=row.replyToMessageId?recent.find(r=>r.messageId===row.replyToMessageId):implicit?prior:null;
        if(target && row.seq-target.seq<=5)ended.add(target.id);
        ended.add(row.id);
        if(related || (nearby && (!topic || /说话|声音|发声|^(这|那)(个|件事|事|个话题)$/u.test(topic)))){
          for(const lang of (langs.length?langs:voices.keys())) voices.set(lang,'closed');
        }
      } else {
        for(const topic of closed) if(text.includes(topic) && /再聊|继续|我想|再说|重新|还是聊/u.test(text)) closed.delete(topic);
        if(nearby && ack.test(text) && !/[?？]|没听|没收|听错|听不到|听不清/u.test(text)){
          for(const lang of (langs.length?langs:latest)) if(['sent','asked'].includes(voices.get(lang))) voices.set(lang,'heard');
        }
        if(request.test(text) && !/不用|别发|不要|没让/.test(text) && (related || nearby || /发.{0,5}句/.test(text))){
          // Only an explicit new request can reopen the old exchange.
          // Anonymous requests have no language until a matching reply arrives.
          latest=langs.length?langs:['any'];
          if(langs.length)voices.delete('any');
          voiceInputs.set(row.messageId,latest);
          for(const lang of latest){
            if(voices.get(lang)==='waiting')continue;
            voices.set(lang,'waiting');episodes.set(lang,{id:row.id,text});used.delete(lang);
          }
          lastVoice=row.seq;
        }
      }
      prior=row;
    } else {
      for(const seg of row.segments??[]){
        if(seg.type!=='record')continue;
        const requested=voiceInputs.get(row.replyToMessageId);
        if(!seg.data?.promiseSource && !requested)continue;
        const sent=recordingLanguages(seg);
        if(voices.get('any')==='waiting' && requested?.includes('any')){
          voices.delete('any');
          for(const lang of sent){voices.set(lang,'waiting');episodes.set(lang,episodes.get('any'));used.delete(lang);
          }
        }
        const matches=[...voices.keys()].filter(l=>voices.get(l)==='waiting' && (l==='any'||sent.has(l)));
        if(!matches.length)continue;
        for(const l of matches){voices.set(l,'sent');used.delete(l);}
        latest=matches; lastVoice=row.seq;
      }
      if(!row.replyToMessageId && (related||nearby||langs.length) && practice.test(text) && !row.segments?.some(s=>s.type==='record')){
        for(const l of voices.keys()) if(!langs.length||l==='any'||langs.includes(l))used.add(l);
      }
      if((related || (nearby && !row.replyToMessageId)) && feedback.test(text) && !row.segments?.some(s=>s.type==='record')){
        for(const l of voices.keys()) if(voices.get(l)==='sent' && (!langs.length||l==='any'||langs.includes(l))) voices.set(l,'asked');
        lastVoice=row.seq;
      }
    }
    if(related && voices.size)lastVoice=row.seq;
  }
  if(!voices.size&&!ended.size)return;
  const labels={waiting:'没有对应语音回执，不追问、不反复承诺',sent:'已发出，可以问一次听感',asked:'已问听感，等对方回应',heard:'对方已经听过，不再追问听感',closed:'对方已要求翻篇'};
  const chances=practiceChances(rt,key,voices,episodes,used);
  const states=[...voices].map(([l,status])=>l+' '+labels[status]+
    (chances.get(l)?.allowed?'。这次若有自己的新想法，可顺口聊一句练习，不讨回执，不承诺补发':'。这次略过旧练习'));
  return {voices,closed,ended,chances,hint:'\n[本私聊主动开口限制] '+states.join('。')+
    (ended.size?'。尊重对方明确说过的翻篇要求，不拿结束话题的来信当开场。':'')+
    '。可聊独立的新鲜事，没合适的就跳过。'};
}

export function restingTopic(decision,topics){
  if(!topics || decision.basis==='planner')return;
  const {clean,reason,evidence}=decision;
  const context=clean+' '+reason;
  if(evidence.some(id=>topics.ended.has(id)))return 'topic-closed';
  for(const topic of topics.closed) if(context.includes(topic))return 'topic-closed';
  const anecdote=(speech.test(context)||follow.test(context)||languages(context).length) && practice.test(clean) && !nag.test(clean) && !promise.test(clean);
  if(!anecdote&&!follow.test(context)&&!(speech.test(context)&&/没|问|听|补|提醒|发不|惦记|排查|忘|之前|那句|那条|练|承诺|欠|还账|声音|发了|发过|发出|约定|尾音|反馈|评价|怎么样/.test(context)))return;
  const langs=languages(context);
  const matched=[...topics.voices].filter(([l])=>!langs.length||langs.includes(l)||l==='any');
  const states=matched.map(([,s])=>s);
  if(!states.length)return;
  if(states.includes('closed'))return 'topic-closed';
  if(anecdote && states.every(s=>s==='waiting'||s==='heard')){
    if(states.includes('heard') && (feedback.test(clean)||/帮.{0,8}听|听听|评评|怎么样/.test(clean)))return 'voice-heard';
    const chances=matched.map(([l])=>topics.chances.get(l));
    if(chances.some(c=>c?.used))return 'practice-shared';
    if(!chances.every(c=>c?.allowed))return 'practice-rest';
    return;
  }
  if(states.includes('heard'))return 'voice-heard';
  if(states.includes('asked'))return 'voice-feedback-asked';
  if(states.includes('waiting'))return 'voice-no-progress';
  if(!feedback.test(clean)||promise.test(clean)&&!feedback.test(reason))return 'voice-already-delivered';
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
