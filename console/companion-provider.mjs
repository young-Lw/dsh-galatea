// The installed DSH Web route owns a session. Its account SDK exposes an
// in-process text stream, but its request contract gives us no verified
// control over persistent body logging at the receiving service. Keep the
// guide on local cards until a separately audited adapter can replace this.
const localOnly = Object.freeze({
  available: false,
  reason: 'archive_unverified',
  async generate() {
    // This gate also applies when a caller skips the availability check.
    throw new Error('GUIDE_PROVIDER_UNAVAILABLE');
  },
});

export function createCompanionProvider() {
  return localOnly;
}
