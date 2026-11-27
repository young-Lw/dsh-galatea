import { readingCurrent } from './read-intent.mjs';
import { canonicalReadingUrl, WEB_BLOCK_ID_PATTERN, WEB_SNAPSHOT_PATTERN } from './web.mjs';
import { bilibiliReference } from './inbound-content.mjs';
import { SPEECH_EXPRESSION_SCHEMA } from './speech-habits.mjs';
import { sourceReceipt } from './topic-sources.mjs';

const snapshotId = new RegExp(WEB_SNAPSHOT_PATTERN);
const blockId = new RegExp(WEB_BLOCK_ID_PATTERN);
const sessionScope = /^(?:group|private):[1-9]\d{4,14}$/;
const webEvidence = new WeakMap();
const linkedReceipts = new WeakMap();

export const VIDEO_EXPRESSION_PROTOCOL = SPEECH_EXPRESSION_SCHEMA +
  ' 视频只可引用本轮 transcript.segments 中的原句，source 填其 id。听写有疑问可省略。';

function ordinaryTurn(rt, key, pending) {
  return rt.speechHabits?.mediaEnabled() && sessionScope.test(key) && pending?.source?.direction === 'in' &&
    !pending.activity && !pending.proactive && !pending.internalVideo &&
    (pending.sources ?? [pending.source]).every(row => row && !row.private && !row.confidential &&
      !row.richContent?.forwarded && row.channel !== 'browser');
}

// Carry only a local request receipt along real links returned in this turn.
// Search snippets and link labels never become learnable text.
function noteLinks(pending, links, receipt) {
  if (!receipt) return;
  const known = linkedReceipts.get(pending) ?? new Map();
  for (const link of links ?? []) {
    const url = canonicalReadingUrl(link?.url);
    if (url && !known.has(url) && known.size < 64) known.set(url, receipt);
  }
  linkedReceipts.set(pending, known);
}

export function noteExpressionSearchSources(rt, key, pending, result) {
  if (ordinaryTurn(rt, key, pending)) noteLinks(pending, result?.sources, sourceReceipt(key, pending.source));
}

// Only the public fetch tool registers evidence, after its own URL and network checks.
// A block's line addresses the returned text, never a cached but omitted paragraph.
export function noteWebExpressionSource(rt, key, pending, result, binding, requestedUrl, readingContext) {
  if (!ordinaryTurn(rt, key, pending) || !binding?.sourceIds?.length ||
      !readingCurrent(rt, key, pending, binding)) return;
  const { reading, status, text } = result ?? {};
  if (!Number.isInteger(status) || status < 200 || status >= 300 || !['partial','content'].includes(reading?.status) ||
      !snapshotId.test(reading.snapshot) || typeof text !== 'string' || !Array.isArray(reading.blocks)) return;
  const identity = canonicalReadingUrl(result.url);
  if (!identity) return;
  const pages = webEvidence.get(pending) ?? new Map();
  const previous = pages.get(reading.snapshot);
  if (previous && previous.identity !== identity || !previous && pages.size >= 5) return;
  const url = canonicalReadingUrl(requestedUrl);
  const receipt = readingContext?.acceptedReceipt ?? previous?.receipt ??
    (url && (readingContext?.capture(url)?.receipt ?? linkedReceipts.get(pending)?.get(url)));
  if (!receipt) return;
  noteLinks(pending, result.links, receipt);
  const page = previous ?? { identity, receipt, segments: new Map() };
  const lines = text.split('\n');
  const at = Date.now();
  const labels = new Set([result.title, ...(result.links ?? []).map(link => link.title)]);
  for (const block of reading.blocks) {
    if (block.kind !== 'paragraph' || block.quotedCodeOrLink || !blockId.test(block.id) || !Number.isInteger(block.line)) continue;
    const line = lines[block.line - 1];
    if (!line?.trim() || labels.has(line)) continue;
    const id = reading.snapshot + ':' + block.id;
    if (page.segments.size < 48 || page.segments.has(id)) page.segments.set(id, { id, text: line, binding, at });
  }
  if (page.segments.size) {
    pages.set(reading.snapshot, page);
    webEvidence.set(pending, pages);
  }
}

export function saveWebExpression(rt, key, pending, expression) {
  if (!rt.speechHabits?.mediaEnabled()) return 'ignored_disabled';
  if (!ordinaryTurn(rt, key, pending) || typeof expression?.source !== 'string') return 'rejected_source';
  const page = webEvidence.get(pending)?.get(expression.source.split(':',1)[0]);
  const segment = page?.segments.get(expression.source);
  if (!segment) return 'rejected_source';
  if (!readingCurrent(rt, key, pending, segment.binding)) return 'rejected_stale';
  return rt.speechHabits.saveMedia(key, expression, {
    kind: 'web', identity: page.identity, receipt: page.receipt, at: segment.at, segments: [{id: segment.id, text: segment.text}],
  });
}

export function videoSpeechAllowed(video, job) {
  if (!video.rt.speechHabits?.mediaEnabled() || job.evidenceStale) return false;
  const meta = job.metadata;
  const ref = bilibiliReference(meta?.url);
  if (!ref?.bvid || ref.bvid !== meta.bvid || (ref.part ?? 1) !== meta.part ||
      !Number.isSafeInteger(meta.cid) || meta.cid <= 0) return false;
  if (job.autonomous) return job.scope === 'self' && !job.sourceId && !job.readBinding;
  return sessionScope.test(job.scope) && video.sharedSourceCurrent(job);
}

// Both the source receipt and the model-visible transcript must identify the line.
export function videoSpeechCandidate(expression, round, at) {
  if (!expression || typeof expression.source !== 'string') return null;
  const source = round.sources.get(expression.source);
  if (!source || !['subtitles','asr'].includes(source.kind)) return null;
  const segment = round.payload.transcript.segments.find(row => row.id === source.id);
  if (typeof expression.phrase !== 'string' || !segment?.text?.includes(expression.phrase)) return null;
  return {expression, at, segment: {id: segment.id, text: segment.text}};
}

export function saveVideoExpression(video, job, candidate) {
  if (!videoSpeechAllowed(video, job) || job.status !== 'done') return 'rejected_source';
  const {bvid, cid, part} = job.metadata;
  return video.rt.speechHabits.saveMedia(job.autonomous ? null : job.scope, candidate.expression, {
    kind: 'video', identity: bvid + ':' + cid + ':p' + part, at: candidate.at, segments: [candidate.segment],
    ...(job.autonomous ? {} : {receipt:job.explorationSource}),
  });
}
