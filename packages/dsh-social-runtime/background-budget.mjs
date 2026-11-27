import{dateKey,HOUR,instant}from'./expansion-common.mjs';
export function backgroundBudget(state={},controls={}, {kind,now=Date.now(),closed=false}={}){
 const calls=(state.calls??[]).filter(Number.isFinite),hourCalls=calls.filter(t=>now-t<HOUR).sort((a,b)=>a-b),dayCalls=calls.filter(t=>dateKey(t)===dateKey(now));
 const hour={used:hourCalls.length,limit:controls.backgroundHourlyCalls??12,settingKey:'backgroundHourlyCalls'},day={used:dayCalls.length,limit:controls.backgroundDailyCalls??80,settingKey:'backgroundDailyCalls'};
 const backoffUntil=kind&&state.failures?.[kind]?state.failures[kind]+600000:0;let reason=null,settingKey=null,used=null,limit=null,retryAt=null;
 if(closed)reason='closed';
 else if(backoffUntil>now){reason='backoff';retryAt=backoffUntil;}
 else if(day.used>=day.limit){reason='shared-daily';({settingKey,used,limit}=day);retryAt=instant(dateKey(now),1440);}
 else if(hour.used>=hour.limit){reason='shared-hourly';({settingKey,used,limit}=hour);retryAt=hourCalls[Math.max(0,hour.used-hour.limit)]+HOUR;}
 return{allowed:!reason,reason,settingKey,used,limit,retryAt,at:now,hour,day};
}
export const quotaBoundary=b=>({reason:b.reason,settingKey:b.settingKey,used:b.used,limit:b.limit,retryAt:b.retryAt,at:b.at});
export function videoFailure(job){
 if(!job.error&&!job.limitWarning)return null;
 return{code:job.error??job.limitWarning?.code,boundary:job.failure?.boundary??job.limitWarning?.boundary??null,evidence:{sampledFrames:job.frameTimes?.length??0,audio:job.audio?.state??null,understood:Boolean(job.result)}};
}
