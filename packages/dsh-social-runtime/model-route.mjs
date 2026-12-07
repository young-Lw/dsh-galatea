import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {atomicJson,safePath} from './store.mjs';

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

export async function dshModelChoices(llm) {
  if (typeof llm?.listProviders !== 'function' || typeof llm.listModels !== 'function') {
    return {choices:[],unavailable:[],status:'unsupported'};
  }
  const providers=llm.listProviders().slice(0,32);
  const results=await Promise.all(providers.map(async provider=>{
    const id=provider.id;
    try {
      const models=await llm.listModels(id);
      const choices=[];
      for (const model of models.slice(0,200)) {
        const route=id+'/'+model.id;
        if (model.inputModalities && !model.inputModalities.includes('text')) continue;
        try { if (!parseModelRoute(route)) continue; } catch { continue; }
        const label=String(model.name||model.id).replace(/[\p{C}]/gu,'').trim().slice(0,150);
        choices.push({id:route,label:label||route});
      }
      return {choices};
    } catch { return {choices:[],unavailable:/^[\w.-]{1,80}$/.test(id)?id:undefined}; }
  }));
  const choices=[...new Map(results.flatMap(r=>r.choices).map(r=>[r.id,r])).values()].slice(0,200);
  return {choices,unavailable:results.flatMap(r=>r.unavailable?[r.unavailable]:[]),status:choices.length?'models':'empty'};
}

function readCatalogFile(admin,name) {
  try {
    const file=safePath(admin,name);
    if (fs.statSync(file).size<=65536) return JSON.parse(fs.readFileSync(file,'utf8'));
  } catch {}
  return null;
}

export function dshModelCatalogSnapshot(admin) {
  return readCatalogFile(admin,'dsh-model-catalog.json');
}

export async function requestDshModelCatalog(admin) {
  const id=randomUUID(),at=Date.now();
  atomicJson(safePath(admin,'dsh-model-catalog-request.json'),{id,at});
  while (Date.now()-at<15000) {
    const result=dshModelCatalogSnapshot(admin);
    if (result?.id===id) return result;
    await delay(350);
  }
  return {choices:[],status:'offline',unavailable:[]};
}

// Run on the existing control timer; the only input is an expiring local request ID.
export function dshModelCatalogWorker(admin,llm,isClosed) {
  let active=false, last;
  return async ()=>{
    if (active || !admin || isClosed()) return;
    const request=readCatalogFile(admin,'dsh-model-catalog-request.json');
    if (!request || request.id===last || !/^[a-f0-9-]{36}$/.test(request.id) ||
        !Number.isFinite(request.at) || request.at>Date.now() || Date.now()-request.at>30000) return;
    last=request.id;active=true;
    try {
      const result=await dshModelChoices(llm);
      if (!isClosed()&&readCatalogFile(admin,'dsh-model-catalog-request.json')?.id===last)
        atomicJson(safePath(admin,'dsh-model-catalog.json'),{id:last,...result});
    } catch {} finally { active=false; }
  };
}
