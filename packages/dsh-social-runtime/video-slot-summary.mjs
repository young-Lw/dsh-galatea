import {VIDEO_ACTIVITIES} from './life-projects.mjs';
import {currentVideoJobEvidence, retainedVideoInputs} from './video-source-retention.mjs';

export const VIDEO_SLOT_ENDED = 'video_slot_ended';

// The processing journal owns the sample. Closing its scheduled slot can
// reference that sample, but cannot create a second viewing or project receipt.
function sampleReference(diary, row) {
  if (typeof row.event !== 'string' || !row.event || !Number.isFinite(row.at)) return null;
  const video = diary.videoLifecycleSource?.();
  if (!Array.isArray(video?.data?.jobs)) return null;

  const project = diary.data.projects.find(p =>
    p.lastResult?.kind === 'video-evidence' && p.lastResult.event === row.event);
  let event, job;
  if (project) {
    // Honour retirement, invalidation and reading corrections through the same
    // source gate as the existing project. A rejected source stays rejected.
    const source = retainedVideoInputs(diary, project);
    event = source.event;
    job = source.job;
  } else {
    event = diary.data.days[row.day]?.events?.find(e => e.id === row.event);
    if (event?.video?.status !== 'processed') return null;
    const candidates = video.data.jobs.filter(j => j?.eventId === row.event &&
      (!Object.hasOwn(event.video, 'job') || event.video.job === j.id));
    if (candidates.length !== 1) return null;
    [job] = candidates;
  }

  if (!event || !job || event.id !== row.event || job.eventId !== event.id ||
      event.activity !== row.activity || event.status !== 'completed' ||
      event.video?.status !== 'processed' || typeof job.id !== 'string' || !job.id ||
      !Number.isFinite(event.start) || !Number.isFinite(event.end) ||
      event.end > row.at || !Number.isFinite(job.at) || job.at < event.start ||
      job.finishedAt > row.at) return null;

  const evidence = currentVideoJobEvidence(video, job, diary.now());
  if (!evidence || event.video.bvid !== evidence.identity.bvid ||
      event.video.range?.start !== job.range.start || event.video.range?.end !== job.range.end ||
      event.video.adequacy !== job.coverage.adequacy) return null;
  return {job: job.id, bvid: evidence.identity.bvid, cid: evidence.identity.cid, part: evidence.identity.part};
}

function sameReference(a, b) {
  return a && b && a.job === b.job && a.bvid === b.bvid && a.cid === b.cid && a.part === b.part;
}

export function summaryEvent(diary, row) {
  if (!VIDEO_ACTIVITIES.includes(row.activity) ||
      !['completed', 'ended-unviewed', VIDEO_SLOT_ENDED].includes(row.type)) return row;

  const {id, seq, day, at, event, activity} = row;
  const slot = {id, seq, day, at, event, activity, type: VIDEO_SLOT_ENDED};
  if (row.type === 'ended-unviewed' || (row.type === VIDEO_SLOT_ENDED && !row.sampleRef)) return slot;
  const ref = sampleReference(diary, row);
  if (!ref || (row.type === VIDEO_SLOT_ENDED && !sameReference(ref, row.sampleRef))) return slot;
  const plan = row.type === VIDEO_SLOT_ENDED ? row.planned : row;
  slot.planned = {title: plan?.title ?? '', ...(plan?.goal ? {goal: plan.goal} : {})};
  slot.sampleRef = ref;
  return slot;
}

export function logActivityEnd(diary, day, event, includeGoal) {
  const fields = {event: event.id, activity: event.activity, type: event.type, title: event.title};
  if (includeGoal) fields.goal = event.goal;
  if (!VIDEO_ACTIVITIES.includes(event.activity) || event.status === 'interrupted') {
    return diary.log(day, event.status, fields);
  }
  if (event.status === 'ended-unviewed') {
    // Retain the old long-summary admission rule for an unviewed slot.
    return diary.log(day, event.status, {event: event.id, activity: event.activity});
  }
  const slot = summaryEvent(diary, {...fields, day, at: diary.now(), type: 'completed'});
  return diary.log(day, VIDEO_SLOT_ENDED, {
    event: event.id, activity: event.activity,
    ...(slot.sampleRef ? {planned: slot.planned, sampleRef: slot.sampleRef} : {})
  });
}

export function assertSlotReferencesCurrent(diary, events) {
  for (const row of events) {
    if (row.type === VIDEO_SLOT_ENDED && row.sampleRef &&
        !sameReference(row.sampleRef, sampleReference(diary, row))) {
      throw Error('STALE_LIFE_VIDEO_SLOT');
    }
  }
}
