// A continuous visual share authorizes a document and viewport, not an exact
// DOM-text snapshot. Counters, captions and comments may change while pixels
// are being captured. Source and sensitive-view checks remain the caller's job.
export function liveViewMatches(before, after, { visual = false } = {}) {
  if (!before || !after || typeof before.documentId !== 'string' || !before.documentId ||
      before.documentId !== after.documentId || typeof before.href !== 'string' ||
      before.href !== after.href || before.url !== after.url ||
      !Array.isArray(before.viewport) || before.viewport.length !== 6 ||
      !Array.isArray(after.viewport) || after.viewport.length !== 6 ||
      !before.viewport.every((value, index) => Number.isFinite(value) && value === after.viewport[index])) return false;
  return visual || before.title === after.title && before.text === after.text;
}
