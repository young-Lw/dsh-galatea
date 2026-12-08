import { directText, isForwarded } from './inbound-content.mjs';
import { automaticHistoryRow } from './context.mjs';
import { unavailableQQSources } from './user-collections.mjs';
import { voiceChoice } from './reply-timing.mjs';
import { resolveVoiceLanguage } from './voice-language.mjs';

const names = {zh: /中文|汉语|普通话/u, ja: /日语|日文|日本語/u, en: /英语|英文/u};
const languages = text => Object.keys(names).filter(lang => names[lang].test(text));
const shortVersion = /^(?:那|那么)?(?:中文|汉语|普通话|日语|日文|日本語|英语|英文)(?:的|那条|那句|版|版本)?呢[呀啊吗嘛？?！!。\s]*$/u;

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
  const sources = job.sources ?? [job.source];
  const words = sources.map(directText).join('\n');
  const choice = voiceChoice({...options,text:words,source:{...job.source,voice:Boolean(job.hasVoice ?? job.source?.voice)}});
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
