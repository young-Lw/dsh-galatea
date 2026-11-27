const TOPIC = /动画|动漫|追番|新番|剧情|番剧|漫画|游戏|通关|抽卡|猫|吃什么|晚饭|午饭|早饭|好饿|好困|笑死|离谱|好可爱|绷不住|你们觉得|有人知道|求推荐|有没有人/;
export function quiet(raw, now) {
  const clock=new Date(now).toLocaleTimeString('en-GB',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit'}),minute=+clock.slice(0,2)*60+ +clock.slice(3,5);
  return String(raw ?? '').split(/[,，;；]/).some(part => {
    const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(part.trim()); if (!m) return false;
    const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
    return a < b ? minute >= a && minute < b : a > b && (minute >= a || minute < b);
  });
}
export function considerInterjection({ cfg, events, state, interests=[],topicTerms=[],affinity=0,grounded=false,dispatch=false,now = Date.now(), random = Math.random }) {
  if (!cfg.proactiveEnabled || !cfg.enabled || cfg.dryRun) return { send: false, reason: 'disabled' };
  if (quiet(cfg.proactiveQuietHours, now)) return { send: false, reason: 'quiet-hours' };
  const recent = events.filter(e => e.direction === 'in' && now-e.receivedAt>=0 && now - e.receivedAt < (cfg.proactiveWindowMinutes ?? 5) * 60000&&now-(e.at??e.receivedAt)<(cfg.proactiveWindowMinutes??5)*60000);
  if (recent.length < (cfg.proactiveMinMessages ?? 2)) return { send: false, reason: 'not-enough-chatter' };
  if (now - recent.at(-1).receivedAt > 90000) return { send: false, reason: 'stale-topic' };
  if (state.lastProactiveAt && now - state.lastProactiveAt < (cfg.proactiveCooldownMinutes ?? 15) * 60000) return { send: false, reason: 'cooldown' };
  if (state.lastSpokeAt && now - state.lastSpokeAt < 90000) return { send: false, reason: 'just-replied' };
  const sent = (state.sentAt ?? []).filter(t => now - t < 3600000);
  if (sent.length >= Math.max(1,Math.min(2,cfg.proactiveMaxPerHour??2))) return { send: false, reason: 'hourly-cap' };
  if ((state.attemptAt??[]).filter(t=>now-t<3600000).length>=4) return {send:false,reason:'model-budget'};
  if (state.lastAttemptAt && now - state.lastAttemptAt < 60000 * Math.min(8, 1 + (state.skipStreak ?? 0))) return { send: false, reason: 'attempt-backoff' };
  const topic = recent.slice(-4).some(e => TOPIC.test(e.text) || topicTerms.some(term=>e.text.includes(term)));
  if(recent.slice(-3).some(e=>/别吵了|不要插话|你闭嘴|正在吵架/.test(e.text)))return{send:false,reason:'give-space'};
  if(dispatch)return{send:true,reason:'window-ready'};
  if(state.lastGateAt&&now-state.lastGateAt<90000)return{send:false,reason:'observation-cooldown'};
  if(grounded)return{send:true,reason:'grounded-topic'};
  const ownInterest=interests.some(interest=>recent.slice(-4).some(e=>e.text.includes(interest)));
  if(topic||ownInterest){const probability=Math.min(.16,(ownInterest ? .1 : .06)+Math.max(0,Math.min(1,affinity/400))*.04);
    return random()<probability?{send:true,reason:'topic-match'}:{send:false,reason:'topic-chance-miss'};}
  const elapsed = Math.min(300000, Math.max(0, now - (state.lastRandomAt || now - 60000)));
  const chance = Math.min(.015,cfg.proactiveRatePerHour > 0 ? 1 - Math.exp(-cfg.proactiveRatePerHour * elapsed / 3600000) : cfg.proactiveChance ?? .01);
  return random() < chance ? { send: true, reason: 'chance' } : { send: false, reason: 'no-natural-entry' };
}
