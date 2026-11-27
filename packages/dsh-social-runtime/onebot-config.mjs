// Connection-only defaults. Persona, learning, memory and budgets belong to the
// social core. No separate memory system or implicit third-party presets exist.
export const ONEBOT_DEFAULTS = Object.freeze({
  enabled: true, mode: 'forward', url: '', accessToken: '', botQQ: '',
  adminUsers: [], dmPolicy: 'admin', allowFrom: [], groupPolicy: 'allowlist', groupAllowFrom: [],
  triggerKeywords: [], ignoreSelf: true, requireMention: true, replyAsQuote: false,
  splitMaxChars: 1200, sendIntervalMs: 800, dryRun: false, reconnectMaxAttempts: 0,
  memeEnabled: true, faceFallback: true, outboundImageMaxBytes: 8388608,
  imageCache: 'off', imageCacheMaxBytes: 2097152, imageCacheDailyCap: 100, imageCacheRetentionDays: 7,
  workspacePath: '', agentPreset: 'social', perChatWorkspace: true, provider: '', model: '', logLevel: 'info',
  proactiveEnabled: false, proactiveRatePerHour: 3, proactiveChance: .02,
  proactiveCooldownMinutes: 15, proactiveMaxPerHour: 4, proactiveQuietHours: '00:00-08:00',
  proactiveMinMessages: 2, proactiveWindowMinutes: 5,
  memoryEnabled: false, memoryBackend: 'file', personaOverrides: '', archiveEvery: 0, warmupImages: false,
});

const IDS = /^[1-9]\d{4,14}$/;
export function validateOneBotUrl(value) {
  if (value === '') return '';
  let url; try { url = new URL(value); } catch { throw new Error('ONEBOT_URL_INVALID'); }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash || url.search || !url.hostname)
    throw new Error('ONEBOT_URL_INVALID');
  return url.href;
}
export function resolveOneBotConfig(raw = {}) {
  const config = { ...ONEBOT_DEFAULTS };
  for (const key of Object.keys(config)) {
    const ref = raw[key]; const value = ref && typeof ref.get === 'function' ? ref.get() : ref;
    if (value !== undefined) config[key] = value;
  }
  if (config.mode !== 'forward') throw new Error('ONEBOT_FORWARD_ONLY');
  config.url = validateOneBotUrl(String(config.url ?? '').trim());
  config.accessToken = String(config.accessToken ?? '');
  if (config.accessToken.length > 4096 || /[\r\n\0]/.test(config.accessToken)) throw new Error('ONEBOT_TOKEN_INVALID');
  config.botQQ = String(config.botQQ ?? '').trim();
  if (config.botQQ && !IDS.test(config.botQQ)) throw new Error('ONEBOT_ACCOUNT_INVALID');
  for (const key of ['adminUsers', 'allowFrom', 'groupAllowFrom']) {
    if (!Array.isArray(config[key]) || config[key].length > 1000) throw new Error('ONEBOT_ACCESS_INVALID');
    config[key] = [...new Set(config[key].map(String).map(s => s.trim()))];
    if (config[key].some(s => !IDS.test(s))) throw new Error('ONEBOT_ACCESS_INVALID');
  }
  if (!['admin', 'open', 'disabled'].includes(config.dmPolicy) || !['allowlist', 'open', 'disabled'].includes(config.groupPolicy))
    throw new Error('ONEBOT_ACCESS_INVALID');
  if (!Array.isArray(config.triggerKeywords) || config.triggerKeywords.some(s => typeof s !== 'string' || s.length > 80)) throw new Error('ONEBOT_TRIGGER_INVALID');
  for (const key of ['enabled', 'dryRun', 'ignoreSelf', 'replyAsQuote', 'memeEnabled', 'faceFallback'])
    if (typeof config[key] !== 'boolean') throw new Error('ONEBOT_CONFIG_INVALID');
  config.workspacePath = String(config.workspacePath ?? '').trim();
  config.agentPreset = 'social'; config.perChatWorkspace = true; config.requireMention = true;
  config.memoryEnabled = false; config.memoryBackend = 'file'; config.personaOverrides = ''; config.archiveEvery = 0; config.warmupImages = false;
  config.reconnectMaxAttempts = Math.max(0, Math.min(1000, Math.trunc(Number(config.reconnectMaxAttempts) || 0)));
  config.splitMaxChars = Math.max(0, Math.min(20000, Math.trunc(Number(config.splitMaxChars) || 0)));
  config.sendIntervalMs = Math.max(0, Math.min(10000, Math.trunc(Number(config.sendIntervalMs) || 0)));
  return config;
}
export { ONEBOT_DEFAULTS as DEFAULTS, resolveOneBotConfig as resolveConfig };
