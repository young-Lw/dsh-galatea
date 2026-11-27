import { frameConsentMatches, frameRequestWords, frameSourceCurrent, materializeMusicExcerpt, musicRequestSources } from './collection-sources.mjs';
import { isForwarded } from './inbound-content.mjs';
import { mediaLookupOffers } from './media-lookup-offer.mjs';
import { MUSIC_CLIP_SECONDS, MUSIC_MAX_OFFSET } from './music-recognition-media.mjs';
import { recognizeMusicClip, musicRecognitionConfigured } from './music-recognition.mjs';

export const musicRecognitionSchema = {
  type:'object', additionalProperties:false, required:['evidence'],
  description:'本人要识别当前或引用语音、音频附件、短视频里的录音时用。只填本轮提出要求的消息 id。',
  properties:{evidence:{type:'string',maxLength:40}},
};

const notes = {
  disabled:'听歌识曲已关闭，可在声音实验室设置。',
  not_configured:'声音实验室尚未配置 AudD 识曲凭证。',
  request_not_explicit:'需要本人带上或引用音视频，明确要求识曲，例如“这里的背景音乐叫什么？”。',
  choose_one_media:'请再引用原消息，指明第几个音视频，或单独发送想识别的那一段。',
  choose_time:'请再引用音视频，说明一个开始位置，例如“从第20秒开始识曲”。',
  source_unavailable:'未取得同一会话中这条原消息的音视频，请重新引用或附上。',
  media_unavailable:'没有取得这段素材的有效原声，可以重新附上录音或短视频。',
  decoder_unavailable:'本机音频截取工具暂不可用，本次没有提交录音。',
  media_too_large:'原素材超过本机 20 MiB 读取上限，可剪短后再提交。',
  turn_limit:'这轮已经受理过一次识曲。',
  search_turn_limit:'这次对话的联网搜索次数已用完，识曲与搜索共用额度。本次没有提交片段。',
  search_hourly_limit:'当前会话最近一小时的联网搜索次数已用完。可以稍后再试，也可在全局设置查看额度。',
  match:'这是 AudD 曲库的录音候选。按返回的曲名和署名回答。只有可核对的版本标记才能提及，不能由歌手或曲名推定原唱、翻唱或现场版本。',
  no_results:'AudD 没有返回匹配。仅凭这段声音无法确定曲名、版本或库内是否收录。',
  service_unavailable:'识曲服务未完成查询，暂时无法判断是否有匹配。',
  unsupported_audio:'这段声音不满足识别服务的片段要求，没有得到匹配结果。',
  auth_required:'AudD 没有接受本机识曲凭证，可在声音实验室查看配置方式。',
  invalid_response:'识曲服务回执不完整，这次无法判断有无匹配。',
  quota_limited:'识曲服务的额度或频率受限，本次没有可用结果。',
  cancelled:'本轮请求、来源或授权已变化，结果已收起。',
};
const status = key => ({status:key,...(notes[key] ? {note:notes[key]} : {})});
const musicTopic = /(?:识曲|歌名|曲名|配乐|背景音乐|BGM|哪首歌|什么歌|谁唱|识别.{0,4}(?:音乐|歌曲))/iu;

// The normal model chooses the tool. An external upload needs an independent
// signal from the sender: either a complete request, or a delivered offer that
// spells out the selected material, time and destination.
function selection(raw, aliases) {
  let words = raw.normalize('NFKC').trim();
  for (const alias of aliases ?? []) {
    if (alias && words.startsWith(alias) && /^[，,、：:\s]/u.test(words.slice(alias.length))) {
      words = words.slice(alias.length).replace(/^[，,、：:\s]+/u,'');
      break;
    }
  }
  if (!words || /[“”「」‘’"《》]|不要|不许|(?:别|不)(?:传|查|发|识别|识曲)|不(?:想|用|能|要).{0,8}(?:查|传|识曲)|假如|如果|[他她](?:说|问)/u.test(words)) return null;
  const indexPattern = /第\s*([1-8一二两三四五六七八])\s*(?:个|条|份|段)(?:音频|音视频|语音|附件|视频|录音)?/gu;
  const matches = [...words.matchAll(indexPattern)];
  if (matches.length > 1 || !matches.length && /第.{1,5}(?:个|条|份|段)/u.test(words)) return {error:'choose_one_media'};
  const index = matches[0]?.[1];
  const ordinal = index ? Number(index) || '零一二三四五六七八'.indexOf(index.replace('两','二')) : null;
  words = words.replace(indexPattern,'这段');
  const timePattern = /从\s*第?\s*(\d{1,3})\s*秒(?:开始|起)?/gu;
  const times = [...words.matchAll(timePattern)];
  const startSeconds = Number(times[0]?.[1] ?? 0);
  words = words.replace(timePattern,'');
  if (times.length > 1 || startSeconds > MUSIC_MAX_OFFSET || /秒|分钟|\d\s*:\s*\d/u.test(words)) return {error:'choose_time'};
  words = words.replace(/^[，,\s]+|[，,?？!！。~～\s]+$/gu,'').replace(/(?:呀|啊|呢|吗|吧|呗|(?<!什)么)$/u,'').trim();
  words = words.replace(/^(?:(?:请问|请|麻烦|你能不能|能不能|可以|能否|有人知道|你知道|我想知道|帮我|帮忙|给我|求)\s*)+/u,'');
  const direct = /^(?:听歌识曲|识曲|识个曲|识别(?:一下)?这首歌)$/u.test(words) ||
    directQuestion.test(words);
  if (!direct && !musicTopic.test(words)) return null;
  return {ordinal,startSeconds,needsConfirmation:!direct};
}

const subject = '(?:(?:这段|这条|这个|这里|这首|这)(?:视频|录音|音频|语音)?(?:里面|里|中)?的?)?';
const music = '(?:背景音乐|配乐|BGM|歌曲|歌名|歌|曲名|音乐|曲子)';
const directQuestion = new RegExp('^(?:(?:查查|查|听听|听|识别|找找|看看)(?:一下|下)?)?' + subject +
  '(?:(?:是|放的是|唱的是)?(?:什么|哪首|哪一首)' + music + '|' + music +
  '(?:是(?:哪首|什么)歌|是什么|叫什么(?:名字)?|叫啥|是哪首|是谁唱的?))$','iu');

// An early routing hint can skip an unrelated full-recording ASR pass. It
// cannot authorize an upload; identifyMusic still checks the actual QQ event.
export function isMusicRecognitionText(raw, aliases) {
  if (typeof raw !== 'string' || raw.length > 160) return false;
  const choice = selection(raw,aliases);
  if (!choice) return false;
  if (!choice.error && !choice.needsConfirmation) return true;
  return musicTopic.test(raw) &&
    /识曲[？?！!。呀啊吗吧\s]*$|(?:想知道|帮我查|请查|识别一下|什么|谁唱|哪首|叫啥)/u.test(raw);
}

function allowed(rt,key,pending,source) {
  const actor = rt.collections?.actor(key,pending);
  if (!actor || rt.cfg.controls?.musicRecognitionEnabled !== true || !frameSourceCurrent(rt.bridge,actor,source)) return false;
  if (pending.musicApproved && !frameConsentMatches(rt.bridge,actor,pending.source,pending.musicApproved.messageId)) return false;
  try {
    return !rt.store.corrections.history(key,{direction:'in',qq:source.sourceQQ,receivedAt:source.receivedAt,text:''}) &&
      !rt.collections.store.sourceRecalled(actor,source);
  } catch { return false; }
}

export const { note:noteMusicOffer, begin:beginMusicTurn } = mediaLookupOffers('musicAsk','musicApproved',allowed);
export function musicResultCurrent(rt,key,pending) {
  const source = pending?.musicResultSource ?? pending?.musicAsk?.source;
  return !source || allowed(rt,key,pending,source);
}

export async function identifyMusic(rt,key,args,exec) {
  if (!args || Object.keys(args).length !== 1 || typeof args.evidence !== 'string' || args.evidence.length > 40)
    return status('invalid_lookup_request');
  const pending = rt.active.get(key), actor = rt.collections?.actor(key,pending);
  if (!actor || pending.activity || exec.signal?.aborted) return status('unavailable_for_turn');
  if (rt.cfg.controls?.musicRecognitionEnabled !== true) return status('disabled');
  const request = pending.source;
  if (args.evidence !== request.id || request.direction !== 'in' || isForwarded(request)) return status('source_unavailable');
  const choice = pending.musicApproved ?? selection(frameRequestWords(rt.bridge,actor,request),rt.identity?.botAliases);
  if (!choice) return status('request_not_explicit');
  if (choice.error) return status(choice.error);
  if (pending.musicRecognitionClaimed) return status('turn_limit');
  pending.musicRecognitionClaimed = true;
  const ready = rt.bridge.opts.musicRecognitionReady ?? musicRecognitionConfigured;
  if (!ready()) return status('not_configured');
  const signals = [exec.signal,pending.controller?.signal].filter(Boolean);
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  const active = () => !signal?.aborted && rt.collections.actor(key,pending)?.account === actor.account &&
    rt.cfg.controls?.musicRecognitionEnabled === true;
  const available = pending.musicApproved ? null : await musicRequestSources(rt.bridge,actor,request);
  if (!active()) return status('cancelled');
  if (available && available.status !== 'available') return status(available.status);
  const ordinal = choice.ordinal ?? (available.rows.length === 1 ? 1 : 0);
  const selected = pending.musicApproved?.source ?? available.rows[ordinal - 1];
  if (!selected) return status('choose_one_media');
  if (!allowed(rt,key,pending,selected)) return status('source_unavailable');
  const startSeconds = choice.startSeconds;
  if (choice.needsConfirmation) {
    const where = selected.origin === 'reply' ? '你引用消息里的' : '你这条消息里的';
    const question = '可以把' + where + '第' + ordinal + '个音视频从第' + startSeconds + '秒起截取最多' + MUSIC_CLIP_SECONDS +
      '秒原声，提交给 AudD 查歌名吗？';
    pending.musicAsk = {source:selected,ordinal,startSeconds,question};
    return {status:'confirmation_required',note:question};
  }
  const turnId = String(exec.agent?.session?.id ?? '') + ':' + pending.startedAt;
  const budget = rt.web.budget(key,turnId).search;
  if (budget.turn >= budget.perTurn) return status('search_turn_limit');
  if (budget.hour >= budget.perHour) return status('search_hourly_limit');
  let bytes;
  try {
    bytes = await materializeMusicExcerpt(rt.bridge,actor,selected,{startSeconds,signal,ffmpeg:rt.cfg.video?.ffmpeg});
  } catch (error) {
    if (!active() || !allowed(rt,key,pending,selected)) return status('cancelled');
    return status(({MUSIC_MEDIA_TOO_LARGE:'media_too_large', MUSIC_DECODER_UNAVAILABLE:'decoder_unavailable'})[error?.code] ?? 'media_unavailable');
  }
  if (!active() || !allowed(rt,key,pending,selected)) return status('cancelled');
  if (!Buffer.isBuffer(bytes) || !bytes.length) return status('media_unavailable');
  let denied;
  function beforeUpload() {
    if (!active() || !allowed(rt,key,pending,selected) || pending.musicRecognitionSubmitted) return 'cancelled';
    try { rt.web.take(key,turnId,'search'); }
    catch (error) {
      denied = /^WEB_SEARCH_TURN_LIMIT/.test(error.message) ? 'search_turn_limit' :
        /^WEB_SEARCH_HOURLY_LIMIT/.test(error.message) ? 'search_hourly_limit' : 'budget_unavailable';
      return 'budget_exhausted';
    }
    pending.musicRecognitionSubmitted = true;
    return true;
  }
  let result;
  try {
    const lookup = rt.bridge.opts.lookupMusicClip ?? recognizeMusicClip;
    result = await lookup(bytes,{signal,beforeUpload});
  } catch { return status(active() ? 'service_unavailable' : 'cancelled'); }
  if (denied) return status(denied);
  if (!active() || !allowed(rt,key,pending,selected)) return status('cancelled');
  pending.musicResultSource = selected;
  return {...result,input:{origin:selected.origin,mediaOrdinal:ordinal,startSeconds},
    ...(notes[result.status] ? {note:notes[result.status]} : {})};
}
