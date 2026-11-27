import { bilibiliReference, directText, isForwarded } from './inbound-content.mjs';
import { explicitReadingUrls } from './read-intent.mjs';
import { foldSongText, matchesSongTitle } from './song-titles.mjs';
import { musicRequestArguments } from './song-requests.mjs';
import { videoCandidates } from './video.mjs';
import { canonicalReadingUrl, WEB_BLOCK_ID_PATTERN, WEB_SNAPSHOT_PATTERN } from './web.mjs';

const hasOnly = (args, fields) => Object.keys(args).every(field => fields.includes(field));
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const contains = (body, value) => nonempty(value) && body.includes(value.trim());
const literal = (sources, value) => sources.some(source => contains(directText(source), value));
const optional = (value, validate) => value === undefined || validate(value);
const blockPattern = new RegExp(WEB_BLOCK_ID_PATTERN);
const snapshotPattern = new RegExp(WEB_SNAPSHOT_PATTERN);

function timeInSources(sources, seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return false;
  return sources.some(source => {
    const text = directText(source).replace(/https?:\/\/[^\s<>）)\]]+/giu, ' ');
    for (const match of text.matchAll(/(?<![\d:.])(?:\d+:){0,2}\d+(?:\.\d+)?(?![\d:.])/g)) {
      const time = match[0].split(':').reduce((sum, field) => sum * 60 + Number(field), 0);
      if (time === seconds) return true;
    }
    return false;
  });
}

function readingArguments(pending, sources, args) {
  return optional(args.question, question => literal(sources, question)) &&
    optional(args.topic, id => pending.visibleTopics?.some(topic => topic.id === id)) &&
    optional(args.curiosity, id => pending.visibleCuriosity?.some(curiosity => curiosity.id === id));
}

function fetchArguments(rt, key, pending, sources, args) {
  if (!hasOnly(args, ['url', 'question', 'topic', 'curiosity', 'followUp', 'snapshot', 'blockIds']) ||
      !readingArguments(pending, sources, args) || !optional(args.followUp, value => typeof value === 'boolean') ||
      !optional(args.snapshot, id => typeof id === 'string' && snapshotPattern.test(id)) ||
      !optional(args.blockIds, ids => Array.isArray(ids) && ids.length <= 8 &&
        ids.every(id => typeof id === 'string' && blockPattern.test(id)))) return false;
  const canonical = typeof args.url === 'string' && canonicalReadingUrl(args.url);
  if (!canonical) return false;
  const explicit = explicitReadingUrls({ ...pending, sources }).some(url => canonicalReadingUrl(url) === canonical);
  const scope = rt.web?.scopes?.get(key), now = rt.web?.now?.() ?? Date.now();
  const grant = scope?.urls?.get(canonical);
  // Grant lookup never admits the shared browser URL. Only the original public
  // reader can populate these independent source receipts.
  if (!explicit && args.followUp === true) return Boolean(scope?.cache?.get('f:' + canonical)?.directReaders?.has(pending.source.qq));
  return explicit || Boolean(grant && now - grant.at < 900000);
}

function songArguments(rt, key, pending, sources, args) {
  if (args.action === 'song_status') return true;
  if (!nonempty(args.title) || !optional(args.artist, nonempty) ||
      !optional(args.mode, mode => ['clip', 'segment', 'full'].includes(mode)) ||
      !optional(args.start, Number.isInteger) || !optional(args.seconds, Number.isInteger)) return false;
  const source = sources.find(candidate => candidate.id === args.evidence);
  if (!source || !contains(directText(source), args.quote)) return false;

  const songs = rt.songs, now = songs?.now?.() ?? Date.now();
  const remembered = songs?.choices?.get(key + '|' + source.qq);
  const prior = remembered?.presented && remembered.source !== source.id && remembered.until > now &&
    remembered.generation === pending.generation && remembered.batch !== pending.songOptions ? remembered : null;
  const previous = songs?.rows?.findLast(row => row.scope === key && row.qq === source.qq);
  const repeat = previous?.status === 'sent' && previous.rendition !== 'play' && previous.generation === pending.generation &&
    (previous.sentAt ?? previous.at) > now - 600000 && /这首|那首|刚才.{0,6}歌/u.test(args.quote) ? previous : null;
  const choice = args.choice === undefined ? null : prior?.tracks?.find(track => track.shown && track.choice === args.choice);
  if (args.choice !== undefined && !choice) return false;

  const title = foldSongText(args.title);
  const explicitTitle = !!title && foldSongText(args.quote).includes(title);
  const sameLookup = prior && nonempty(prior.title) && foldSongText(prior.title) === title;
  if (!explicitTitle && !sameLookup && ![choice, repeat].some(track => track && matchesSongTitle(args.title, track))) return false;
  return args.artist === undefined || foldSongText(directText(source)).includes(foldSongText(args.artist)) ||
    [choice?.artist, sameLookup && prior.artist, repeat?.artist].some(artist => artist && foldSongText(artist) === foldSongText(args.artist));
}

function videoArguments(rt, key, pending, sources, args) {
  if (args.action === 'search') return hasOnly(args, ['action', 'query']) && literal(sources, args.query);
  if (args.action === 'info' || args.action === 'analyze') {
    const fields = args.action === 'info' ? ['action', 'video'] : ['action', 'video', 'start', 'end', 'question', 'topic', 'curiosity'];
    const ref = bilibiliReference(args.video);
    return hasOnly(args, fields) && ref && readingArguments(pending, sources, args) &&
      optional(args.start, seconds => timeInSources(sources, seconds)) &&
      optional(args.end, seconds => timeInSources(sources, seconds)) &&
      videoCandidates(sources.map(source => ({ ...source, text: directText(source) }))).some(candidate => candidate.url === ref.url);
  }
  const sameJob = id => rt.video?.data?.jobs?.some(job => job.id === id && job.scope === key);
  if (args.action === 'status') return hasOnly(args, ['action', 'job']) && optional(args.job, sameJob);
  if (args.action === 'detail') return hasOnly(args, ['action', 'job', 'times', 'question', 'topic', 'curiosity']) && sameJob(args.job) &&
    Array.isArray(args.times) && args.times.length > 0 && args.times.length <= 4 &&
    args.times.every(seconds => timeInSources(sources, seconds)) && readingArguments(pending, sources, args);
  if (args.action === 'cancel') return hasOnly(args, ['action', 'job']) && sameJob(args.job) &&
    sources.some(source => /(?:取消|停止|撤销).{0,12}(?:视频|观看)|(?:视频|观看).{0,12}(?:取消|停止|撤销)/u.test(directText(source)));
  return false;
}

export function prepareActivityToolArguments(rt, key, pending, { name, arguments: args } = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || !pending?.source?.qq ||
      key !== 'private:' + pending.source.qq || pending.source.qq !== rt.identity?.ownerQQ || pending.proactive || pending.internalVideo) return null;
  const sources = (pending.sources ?? [pending.source]).filter(source => source?.qq === pending.source.qq &&
    source.direction === 'in' && !source.private && !source.confidential && !source.voice && !isForwarded(source));
  if (!sources.length) return null;

  let allowed;
  switch (name) {
    case 'social_voice': {
      const music = musicRequestArguments(args);
      return music && songArguments(rt, key, pending, sources, music) ? music : null;
    }
    case 'social_web_search':
      allowed = hasOnly(args, ['query', 'question', 'topic', 'curiosity']) && literal(sources, args.query) && readingArguments(pending, sources, args);
      break;
    case 'social_web_fetch':
      return fetchArguments(rt, key, pending, sources, args) ? { ...args, url: canonicalReadingUrl(args.url) } : null;
    case 'social_video':
      if (!videoArguments(rt, key, pending, sources, args)) return null;
      return args.video === undefined ? args : { ...args, video: bilibiliReference(args.video).url };
    case 'social_recall':
      if (args.reminder !== undefined || args.feedWatch !== undefined) {
        // Only a direct QQ request can delegate a future send. The reminder
        // tool reopens its journal record and validates the date and text.
        const operation = args.reminder !== undefined ? 'reminder' : 'feedWatch';
        const request=args[operation];
        if (!hasOnly(args,[operation]) || !request || typeof request!=='object' ||
            !sources.some(source=>source.id===request.evidence)) return null;
        const {wording,...fromChat}=request;
        return {[operation]:fromChat};
      }
      // The prior recall call generates these unguessable, turn-scoped refs.
      // The original tool rechecks authority and returns only historical QQ images.
      allowed = args.imageRefs === undefined
        ? hasOnly(args, ['query', 'before']) && literal(sources, args.query) && optional(args.before, date => literal(sources, date))
        : hasOnly(args, ['imageRefs']) && Array.isArray(args.imageRefs) && args.imageRefs.length > 0 && args.imageRefs.length <= 2 &&
          args.imageRefs.every(id => typeof id === 'string' && /^hi_[a-f0-9]{24}$/.test(id));
      break;
    case 'social_cross_recall':
      allowed = hasOnly(args, ['query', 'group']) && literal(sources, args.query) && optional(args.group, id => literal(sources, id));
      break;
    case 'social_life':
      allowed = args.action === 'state' && hasOnly(args, ['action']) ||
        args.action === 'plan_trip' && hasOnly(args, ['action', 'place', 'days']) && literal(sources, args.place) &&
        optional(args.days, days => Number.isInteger(days) && literal(sources, String(days)));
      break;
    case 'social_relay': {
      const source = sources.find(candidate => candidate.id === args.evidence);
      allowed = source && (args.action === 'send' && hasOnly(args, ['action', 'evidence', 'target', 'text']) &&
        literal(sources, args.target) && literal(sources, args.text) || args.action === 'cancel' && hasOnly(args, ['action', 'evidence']) &&
        /(?:取消|停止|撤回).{0,12}(?:转达|口信|代传)|(?:转达|口信|代传).{0,12}(?:取消|停止|撤回)/u.test(directText(source)));
      break;
    }
    default: return null;
  }
  return allowed ? args : null;
}
