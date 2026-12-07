// Credentials and endpoints belong to the DSH provider. Store only its registered IDs.
export function parseModelRoute(value) {
  if (typeof value !== 'string' || value.length > 320) throw Error('请填写 DSH 的提供商ID/模型ID，或留空跟随默认模型');
  const text = value.trim();
  if (!text) return undefined;
  const match = /^([\w.-]+)\/([\w.@+:-]+(?:\/[\w.@+:-]+)*)$/u.exec(text);
  if (!match) throw Error('请填写 DSH 的提供商ID/模型ID，例如 local/qwen3');
  return {provider: match[1], model: match[2]};
}

export function modelSelection(opts, cfg, background = false) {
  const controls = cfg?.controls;
  const override = background && controls?.backgroundModelRoute || controls?.chatModelRoute;
  const explicit = override ? parseModelRoute(override) : opts.config;
  const selected = opts.ctx?.agentDefaultModel?.currentSelection?.();
  const provider = explicit?.provider || selected?.provider;
  const model = explicit?.model || (provider === selected?.provider ? selected?.model : undefined);
  if (!provider || !model) return undefined;
  const same = provider === selected?.provider && model === selected?.model;
  return {provider, model, ...(same && selected.reasoningEffort ? {reasoningEffort: selected.reasoningEffort} : {})};
}

function originalFlash(route) {
  return route.model === 'deepseek-flash' && ['deepseek-account', 'deepseek'].includes(route.provider);
}

export function socialCall(call, cfg = {}) {
  if (!call?.provider || !call.model) throw Error('请先在 DSH 选择模型，或在全局设置填写聊天模型');
  if (!originalFlash(call)) return call;
  const effort = ['high','max'].includes(cfg.reasoningEffort) ? cfg.reasoningEffort : call.reasoningEffort || 'max';
  return {...call, reasoningEffort: effort,
    maxTokens: Math.max(8192, Math.min(16384, Number(cfg.maxTokens) || 8192))};
}

export function backgroundOptions(route) {
  return originalFlash(route) ? {reasoningEffort: 'off'} : {};
}
