import { frameConsentMatches, frameRequestImages, frameRequestWords, frameSourceCurrent, materializeCollectionSource } from './collection-sources.mjs';
import { lookupAnimeFrame } from './anime-frame-search.mjs';
import { isForwarded } from './inbound-content.mjs';
import { mediaLookupOffers } from './media-lookup-offer.mjs';

export const animeFrameSchema = {
  type:'object', additionalProperties:false, required:['evidence'],
  description:'本人明确要求查当前或引用动画截图的作品出处时用。外送一张图到 trace.moe；只能填本人当前委托的消息 id。',
  properties:{evidence:{type:'string', maxLength:40}},
};

// Most requests are interpreted in the normal chat turn. Uploading an image is
// a separate capability: accept a complete first-party request, never a phrase
// taken out of a denial, a quoted conversation, an explanation or a caption.
const polite = /^(?:请问|请|麻烦|你能不能|能不能|可不可以|你可以|可以|能否|有人知道|你知道|我想知道|我想问|我想|帮我|帮忙|给我|求)\s*/u;
const lookupVerb = /^(?:识别|查询|查找|查查|找找|搜搜|看看|查|搜|找|看)(?:一下|下)?\s*/u;
const frameSubject = /^(?:这张动画截图|这张截图|这张图片|这张图|这张|这帧|这个画面|这段画面|这图|此图|这个|这|它|那)/u;
const titleQuestion = /^(?:是|出自|来自|属于)?(?:哪(?:一?[部个])?|什么)(?:番剧|番|动漫|动画片?|作品)(?:里(?:面)?的?|中的|的)?$/u;
const originQuestion = /^(?:的)?(?:动画|动漫|番剧)?(?:出处|番名|片名)$/u;
const frameOrdinal = /第\s*([1-8一二两三四五六七八])\s*张(?:截图|图片|图)?/gu;
function requestSelection(raw, aliases) {
  let words = raw.normalize('NFKC').trim();
  for (const alias of aliases ?? []) {
    if (alias && words.startsWith(alias) && /^[，,、：:\s]/u.test(words.slice(alias.length))) {
      words = words.slice(alias.length).replace(/^[，,、：:\s]+/u,''); break;
    }
  }
  words = words.replace(/[?？!！。~～\s]+$/u,'').replace(/(?:呀|啊|呢|吗|吧|呗|么)$/u,'').trim();
  const ordinals = [...words.matchAll(frameOrdinal)];
  if (ordinals.length > 1 || !ordinals.length && /第.{1,5}张/u.test(words)) return null;
  const value = ordinals[0]?.[1];
  const ordinal = value ? Number(value) || '零一二三四五六七八'.indexOf(value.replace('两','二')) : null;
  words = words.replace(frameOrdinal,'这张图');
  while (polite.test(words)) words = words.replace(polite,'');
  words = words.replace(/^用\s*trace\.moe\s*/iu,'');
  if (!/^(?:找番|识番|搜番)$/u.test(words)) {
    const subject = words.replace(lookupVerb,'').replace(frameSubject,'');
    if (!titleQuestion.test(subject) && !originQuestion.test(subject)) {
      // The ordinary model proposes this route. These loose hints can only
      // request a separately delivered confirmation, never grant an upload.
      if (!/(?:番名|找番|出处|哪.{0,4}(?:番|动漫|动画)|什么(?:番|动漫|动画))/u.test(words) ||
          /(?:别查|不要|不[查搜传]|不许|不准|不是问|别.{0,4}(?:查|搜|传)|[他她][说问]|假如|如果|[“”「」"‘’])/u.test(words)) return null;
      return {ordinal, needsConfirmation:true};
    }
  }
  return {ordinal};
}

const unavailable = () => ({status:'source_unavailable',note:'请把要找出处的一张动画截图发在当前会话，或引用其原消息。'});
const choose = () => ({status:'choose_one_image',note:'请只发要查的那张，或再引用原消息明确“帮我查第二张图的出处”等。'});
const verdicts = {
  match:'画面有较强匹配，仍属候选。只使用返回的片名、集数、时间和相似度。',
  ambiguous:'多处画面很接近。列出候选差异，保留不确定性。',
  weak:'相似度太低，无法据此确定作品、集数或时间。检索没有证实库中是否收录了真正的作品。',
  no_results:'服务成功查完，这张图没找到候选，作品是否已收录仍未知。',
  unsupported_image:'本机无法将这张图作为一帧提交，可提供原始静态截图。',
  service_unavailable:'服务未完成本次查询，暂时无法判断有无匹配。',
  invalid_response:'服务回执不完整，暂时无法判断有无匹配。',
  quota_limited:'服务当前的额度、请求频率或并发受限，这次未取得可用结果。',
  cancelled:'本次查询已取消。',
};
function sourceStillAllowed(rt, key, pending, source) {
  const actor = rt.collections.actor(key, pending);
  if (!actor || rt.cfg.controls?.animeFrameLookupEnabled !== true || !frameSourceCurrent(rt.bridge, actor, source)) return false;
  if (pending.animeApproved && !frameConsentMatches(rt.bridge,actor,pending.source,pending.animeApproved.messageId)) return false;
  const corrections = rt.store.corrections;
  if (corrections.history(key,{direction:'in',qq:source.sourceQQ,receivedAt:source.receivedAt,text:source.description ?? ''})) return false;
  try { return !rt.collections.store.sourceRecalled(actor, source); }
  catch { return false; }
}

export function animeResultCurrent(rt,key,pending) {
  const source = pending?.animeResultSource ?? pending?.animeAsk?.source;
  return !source || sourceStillAllowed(rt,key,pending,source);
}

export const { note:noteFrameOffer, begin:beginFrameTurn } =
  mediaLookupOffers('animeAsk','animeApproved',sourceStillAllowed);

export async function findAnimeFrame(rt, key, args, exec) {
  if (!args || Object.keys(args).length !== 1 || typeof args.evidence !== 'string' || args.evidence.length > 40)
    return {status:'invalid_lookup_request'};
  const pending = rt.active.get(key), actor = rt.collections?.actor(key,pending);
  const signal = exec.signal;
  if (!actor || pending.activity || signal?.aborted) return {status:'unavailable_for_turn'};
  if (rt.cfg.controls?.animeFrameLookupEnabled !== true) return {status:'disabled',note:'本机未启用截图找番，可在视频小窗设置。'};
  const request = pending.source;
  if (args.evidence !== request?.id || request?.direction !== 'in' || isForwarded(request)) return unavailable();
  const approved = pending.animeApproved;
  const choice = approved ?? requestSelection(frameRequestWords(rt.bridge, actor, request),rt.identity?.botAliases);
  if (!choice) return {status:'request_not_explicit',note:'这条原消息不足以确定本人希望向 trace.moe 提交截图。可请本人带图或引用原图说“帮我查这张图的出处”。'};
  if (pending.animeFrameClaimed) return {status:'turn_limit',note:'这一轮已经受理过截图找番。'};
  pending.animeFrameClaimed = true;
  const current = () => !signal?.aborted && rt.collections.actor(key,pending)?.account === actor.account &&
    rt.cfg.controls?.animeFrameLookupEnabled === true;
  try {
    const images = approved ? null : await frameRequestImages(rt.bridge,actor,request);
    if (!current()) return {status:'cancelled'};
    if (images && images.status !== 'available') return images.status === 'choose_one_image' ? choose() : unavailable();
    const ordinal = choice.ordinal ?? (images.rows.length === 1 ? 1 : 0);
    const selected = approved?.source ?? images.rows[ordinal - 1];
    if (!selected) return choose();
    if (!sourceStillAllowed(rt,key,pending,selected)) return unavailable();
    if (choice.needsConfirmation) {
      const which = selected.origin === 'reply' ? '你引用的那条消息' : '你这条消息';
      const question = '可以把' + which + '里的第' + ordinal + '张图提交给 trace.moe，查动画出处吗？';
      pending.animeAsk = {source:selected,ordinal,question};
      return {status:'confirmation_required',note:question};
    }
    const turnId = String(exec.agent?.session?.id ?? '') + ':' + pending.startedAt;
    const budget = rt.web.budget(key,turnId).search;
    if (budget.turn >= budget.perTurn) return {status:'search_turn_limit'};
    if (budget.hour >= budget.perHour) return {status:'search_hourly_limit'};
    const material = await materializeCollectionSource(rt.bridge,actor,selected);
    if (!current() || !sourceStillAllowed(rt,key,pending,selected)) return {status:'cancelled'};
    if (!material?.bytes) return {status:'image_unavailable',note:'未取得这一张的原图。'};
    let denied;
    function beforeUpload() {
      if (!current() || !sourceStillAllowed(rt,key,pending,selected)) return 'cancelled';
      if (pending.animeFrameSubmitted) return 'cancelled';
      try { rt.web.take(key,turnId,'search'); }
      catch (error) {
        const code = /^WEB_SEARCH_(TURN|HOURLY)_LIMIT/.exec(error.message)?.[1];
        denied = code === 'TURN' ? 'search_turn_limit' : code === 'HOURLY' ? 'search_hourly_limit' : 'budget_unavailable';
        return 'budget_exhausted';
      }
      pending.animeFrameSubmitted = true;
      return true;
    }
    const signals = [signal,pending.controller?.signal].filter(Boolean);
    const lookup = rt.bridge.opts.lookupAnimeFrame ?? lookupAnimeFrame;
    const result = await lookup(material.bytes,{signal:signals.length ? AbortSignal.any(signals) : undefined,beforeUpload});
    if (denied) return {status:denied};
    if (!current() || !sourceStillAllowed(rt,key,pending,selected)) return {status:'cancelled'};
    pending.animeResultSource = selected;
    if (result.status === 'weak') {
      const bestSimilarity = result.candidates[0]?.similarity;
      return {provider:result.provider,status:'weak',bestSimilarity,input:{origin:selected.origin,imageOrdinal:ordinal},note:verdicts.weak};
    }
    return {...result, input:{origin:selected.origin, imageOrdinal:ordinal}, note:verdicts[result.status]};
  } catch {
    const status = current() ? 'service_unavailable' : 'cancelled';
    return {status,note:verdicts[status]};
  }
}
