// Operates only at a turn boundary. A provider may report no quota information.
export function agentRouting(input, available) {
  if (!input || !available.includes(input.primary) || typeof input.autoSwitch !== 'boolean' ||
      typeof input.warnLow !== 'boolean' || !Array.isArray(input.fallbacks) ||
      input.fallbacks.some(id => !available.includes(id) || id===input.primary) ||
      input.fallbacks.length !== new Set(input.fallbacks).size ||
      (input.autoSwitch && !input.fallbacks.length)) throw Error('接班设置需要选择当前 Agent 和不同的备用 Agent');
  const reserves = {};
  if (input.reserves !== undefined && (!input.reserves || typeof input.reserves !== 'object' || Array.isArray(input.reserves))) throw Error('额度保留设置格式有误');
  for (const [agent,rule] of Object.entries(input.reserves ?? {})) {
    if (!available.includes(agent) || !rule || !['percent','tokens'].includes(rule.unit) ||
        !Number.isSafeInteger(rule.value) || rule.value < 0 || rule.unit==='percent' && rule.value>100) throw Error('额度保留设置的单位或数值有误');
    reserves[agent]={unit:rule.unit,value:rule.value};
  }
  if (input.returnWhenReady!==undefined && typeof input.returnWhenReady!=='boolean') throw Error('恢复后切回设置无效');
  return {primary:input.primary,autoSwitch:input.autoSwitch,fallbacks:[...input.fallbacks],warnLow:!input.autoSwitch && input.warnLow,
    returnWhenReady:input.autoSwitch && input.returnWhenReady!==false,reserves};
}

function fresh(report,current,now) {
  return report?.kind==='available' && report.agent===current && report.authoritative===true &&
    Number.isFinite(report.observedAt) && report.observedAt<=now && now-report.observedAt<=300000 &&
    Number.isFinite(report.validUntil) && report.validUntil>now && Number.isFinite(report.remaining) &&
    report.remaining>=0 && (report.unit==='tokens' && Number.isSafeInteger(report.remaining) || report.unit==='percent' && report.remaining<=100);
}
function blocked(policy,current,report,now) {
  const reserve=policy.reserves?.[current];
  return fresh(report,current,now) && (report.remaining===0 || reserve?.unit===report.unit && report.remaining<=reserve.value);
}

// Record a stop across process restarts. Recovery needs fresh readings for both
// subscription windows, or the API account window. An elapsed reset is not evidence.
export function nextBoundAgent(policy,previous,readings,{now=Date.now(),rejected}={}){
  const agents=[policy.primary,...policy.fallbacks];
  const stopped={...previous.stopped};
  for(const agent of agents){
    const windows=agent==='antigravity'?['five-hour','weekly']:['account'];
    const valid=readings[agent].filter(r=>windows.includes(r.window)&&fresh(r,agent,now));
    if(agent===rejected){
      stopped[agent]=now;
    }else if(valid.some(r=>blocked(policy,agent,r,now))){
      const newest=Math.max(...valid.filter(r=>blocked(policy,agent,r,now)).map(r=>r.observedAt));
      stopped[agent]=Math.max(stopped[agent]??0,newest);
    }else if(stopped[agent]!==undefined && windows.every(w=>valid.some(r=>r.window===w&&r.observedAt>stopped[agent]))){
      delete stopped[agent];
    }
  }
  let active=agents.includes(previous.active)?previous.active:policy.primary;
  if(policy.returnWhenReady&&stopped[policy.primary]===undefined)active=policy.primary;
  if(stopped[active]!==undefined && policy.autoSwitch)active=agents.find(id=>stopped[id]===undefined)??active;
  return {active,stopped,paused:stopped[active]!==undefined};
}
export function quotaDecision(policy,current,report,tried = [],now=Date.now()) {
  if (report?.kind === 'exhausted' || blocked(policy,current,report,now)) {
    const next = policy.autoSwitch && [policy.primary,...policy.fallbacks].find(id=>id!==current&&!tried.includes(id));
    return next ? {action:'switch',agent:next} : {action:'pause'};
  }
  if (fresh(report,current,now) && report.unit==='percent' && report.remaining<=10 &&
      !policy.autoSwitch && policy.warnLow) return {action:'warn'};
  return {action:'stay'};
}

// previousBlocks records only windows known to have stopped this primary.
// A passed reset time permits a single check. It never certifies a refill.
export function recoveryDecision(policy,{primary,active,previousBlocks=[],readings=[],now=Date.now(),inTurn=false,probeAttempted=false}){
  if (!policy.returnWhenReady || !policy.autoSwitch || policy.primary!==primary || active===primary || inTurn) return {action:'stay'};
  const valid=readings.filter(r=>fresh(r,primary,now));
  const blocking=valid.filter(r=>blocked(policy,primary,r,now));
  const unresolved=previousBlocks.filter(b=>!valid.some(r=>r.window===b.window));
  const waiting=[...blocking,...unresolved.filter(b=>!Number.isFinite(b.resetAt)||b.resetAt>now)];
  if(waiting.length){
    const resetTimes=[...waiting,...unresolved].map(w=>w.resetAt);
    const next=resetTimes.length && resetTimes.every(t=>Number.isFinite(t)&&t>0)?Math.max(...resetTimes):0;
    return next>now?{action:'stay',nextTryAt:next}:{action:'stay'};
  }
  if (valid.length && !unresolved.length) return {action:'switch',agent:primary};
  return probeAttempted?{action:'stay'}:{action:'probe',agent:primary};
}
