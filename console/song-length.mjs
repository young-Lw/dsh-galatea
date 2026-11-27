export const FULL_SONG_SECONDS = 360;
export const SECTION_SECONDS = 90;

// Only local song-library jobs can request these modes. Uploaded previews
// keep their separate 30-second limit.
export function songRange({mode='clip', seconds, start}) {
  if (mode === 'full') {
    if (seconds !== undefined || start !== undefined) throw Error('整首从头到尾生成，请勿同时指定区间');
    return {mode};
  }
  if (mode !== 'clip' && mode !== 'segment') throw Error('请选择短唱、唱一段或整首');
  if (seconds === undefined) seconds = mode === 'clip' ? 14 : 60;
  const max = mode === 'clip' ? 30 : SECTION_SECONDS;
  if (!Number.isFinite(seconds) || seconds < 3 || seconds > max ||
      (start !== undefined && (!Number.isFinite(start) || start < 0 || start > 86400))) {
    throw Error('点唱时长须在 3–'+max+' 秒之间，开始位置须在录音内');
  }
  return {mode, seconds, ...(start === undefined ? {} : {start})};
}

export function matchesRange(old, range) {
  // Jobs from previous versions did not record their window in state. Their
  // only QQ request was a 14-second automatic clip.
  return (old.performance ?? 'sing') === (range.performance ?? 'sing') &&
    (old.mode ?? 'clip') === range.mode &&
    (old.seconds ?? (old.mode === 'full' ? undefined : 14)) === range.seconds &&
    old.start === range.start;
}
