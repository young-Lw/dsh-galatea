import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';

// One local ACP v1 conversation. The caller owns the workspace and executable.
// This client advertises no filesystem or terminal features.
export class AcpError extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

export function acpConnection(profile, cwd, {timeoutMs = 45000, env = process.env} = {}) {
  const child = spawn(profile.executable, profile.args, {cwd, env, shell:false, windowsHide:true, stdio:'pipe'});
  const pending = new Map();
  const decoder = new StringDecoder('utf8');
  let buffer = '', nextId = 1, ended, sessionId, reply = '', receiving = false;
  function close(kind = 'closed') {
    if (ended) return;
    ended = new AcpError(kind);
    for (const job of pending.values()) { clearTimeout(job.timer); job.reject(ended); }
    pending.clear();
    child.stdin.destroy();
    child.kill();
  }
  function send(message) {
    if (ended) throw ended;
    child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...message}) + '\n');
  }
  function receive(msg) {
    if (!msg || msg.jsonrpc !== '2.0') return close('protocol');
    if (typeof msg.method === 'string') {
      if (Object.hasOwn(msg,'id')) {
        if (msg.method === 'session/request_permission') send({id:msg.id,result:{outcome:{outcome:'cancelled'}}});
        else send({id:msg.id,error:{code:-32601,message:'Client capability unavailable'}});
      } else if (receiving && msg.method === 'session/update' && msg.params?.sessionId === sessionId) {
        const update = msg.params.update;
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string') {
          reply += update.content.text;
          if (reply.length > 16000) close('protocol');
        }
      }
      return;
    }
    const job = pending.get(msg.id);
    if (!job) return;
    clearTimeout(job.timer);
    pending.delete(msg.id);
    if (msg.error) {
      const err = msg.error;
      const kind = err.code === -32000 ? 'auth' : /\b(?:individual quota reached|quota exhausted|quota exceeded)\b/i.test(String(err.message)) ? 'quota' : 'agent-error';
      job.reject(new AcpError(kind));
    } else if (Object.hasOwn(msg,'result')) job.resolve(msg.result);
    else job.reject(new AcpError('protocol'));
  }
  child.stderr.resume();
  child.on('error', e => close(e.code === 'ENOENT' ? 'missing' : 'start'));
  child.on('close', () => close('closed'));
  child.stdin.on('error', () => close('closed'));
  child.stdout.on('data', chunk => {
    if (ended) return;
    buffer += decoder.write(chunk);
    while (!ended) {
      const end = buffer.indexOf('\n');
      if (end < 0) { if (buffer.length > 1024*1024) close('protocol'); break; }
      if (end > 1024*1024) { close('protocol'); break; }
      const line = buffer.slice(0,end).trim();
      buffer = buffer.slice(end+1);
      if (!line) continue;
      try { receive(JSON.parse(line)); } catch { close('protocol'); }
    }
  });
  function request(method,params) {
    if (ended) return Promise.reject(ended);
    const id = nextId++;
    return new Promise((resolve,reject) => {
      pending.set(id,{resolve,reject,timer:setTimeout(() => close('timeout'),timeoutMs)});
      send({id,method,params});
    });
  }
  return {
    async initialize() {
      const result = await request('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'galatea',title:'Galatea',version:'1.70.36'}});
      if (result?.protocolVersion !== 1) throw new AcpError('protocol');
      return {protocol:1, name:String(result.agentInfo?.name || profile.label).slice(0,100)};
    },
    async newSession() {
      const result = await request('session/new',{cwd,mcpServers:[]});
      if (typeof result?.sessionId !== 'string' || !result.sessionId) throw new AcpError('protocol');
      sessionId = result.sessionId;
      return result;
    },
    async selectModel(session, requested) {
      const config = session.configOptions?.find(option => option.type === 'select' && (option.category === 'model' || option.id === 'model'));
      const choices = config ? (config.options ?? []).flatMap(x => Array.isArray(x.options) ? x.options : [x]).map(x => ({id:x.value,label:x.name})) :
        (session.models?.availableModels ?? []).map(x => ({id:x.modelId,label:x.name}));
      const current = config?.currentValue ?? session.models?.currentModelId;
      if (!requested) return String(current ?? '').slice(0,150);
      // Preset Hydrogen resolves only a reported Hydrogen option, never the default model by accident.
      const match = choices.find(x => x.id === requested) ?? (requested === 'gemini-4-hydrogen' ?
        choices.find(x => /^gemini[ -]4[ -]hydrogen(?:[ -](?:medium|\(medium\)))?$/i.test(x.id) || /^Gemini 4 Hydrogen$/i.test(x.label)) : null);
      if (!match) throw new AcpError('model-unavailable');
      if (current !== match.id) {
        if (config) {
          const result = await request('session/set_config_option',{sessionId,configId:config.id,value:match.id});
          if (result?.configOptions?.find(x => x.id === config.id)?.currentValue !== match.id) throw new AcpError('model-unavailable');
        } else await request('session/set_model',{sessionId,modelId:match.id});
      }
      return match.id;
    },
    async prompt(text) {
      if (!sessionId || receiving) throw new AcpError('protocol');
      reply = ''; receiving = true;
      try {
        const result = await request('session/prompt',{sessionId,prompt:[{type:'text',text}]});
        if (result?.stopReason !== 'end_turn' || !reply.trim()) throw new AcpError('incomplete');
        return reply.trim();
      } finally { receiving = false; }
    },
    close,
  };
}
