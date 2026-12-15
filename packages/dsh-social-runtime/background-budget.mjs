import{dateKey,HOUR,instant}from'./expansion-common.mjs';
export function backgroundBudget(state={},controls={}, {kind,now=Date.now(),closed=false}={}){
 const calls=(state.calls??[]).filter(Number.isFinite),hourCalls=calls.filter(t=>now-t<HOUR).sort((a,b)=>a-b),dayCalls=calls.filter(t=>dateKey(t)===dateKey(now));
 const hour={used:hourCalls.length,limit:controls.backgroundHourlyCalls??12,settingKey:'backgroundHourlyCalls'},day={used:dayCalls.length,limit:controls.backgroundDailyCalls??80,settingKey:'backgroundDailyCalls'};
 const backoffUntil=kind&&state.failures?.[kind]?Math.max(state.failures[kind]+600000,state.retryAfter?.[kind]??0):0;let reason=null,settingKey=null,used=null,limit=null,retryAt=null;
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

// Keep only a closed vocabulary. Provider messages can include private inputs.
const reasons={
 timeout:'请求超时',network:'网络连接失败',auth:'模型服务拒绝了当前凭据或权限',
 quota:'模型服务额度不足',limit:'模型服务限流',invalid:'模型服务不接受本次请求',upstream:'模型服务暂时不可用',model:'模型请求失败，服务未提供可识别原因',
 route:'后台模型未就绪',size:'输入超过本机长度限制',format:'模型结果格式或活动内容不符合要求',
 conflict:'项目或日程已变化，未采用过期结果',storage:'本地保存失败',interrupted:'上次处理被中断',
 image:'无法读取或解码图片',attachment:'图片未能交给模型',expired:'原图已过期',
 legacy:'旧版没有记录具体原因',unknown:'处理未完成，原因不明'
};
export const failureText=code=>Object.hasOwn(reasons,code)?reasons[code]:reasons.unknown;
export function failureKind(error,stage='request'){
 const status=Number(error?.status??error?.statusCode??error?.response?.status??error?.cause?.status);
 const code=String(error?.code??error?.cause?.code??'');
 const msg=String(error?.message??'');
 if(error?.name==='TimeoutError'||/TIMEDOUT|TIMEOUT/.test(code))return 'timeout';
 if(error?.name==='AbortError')return 'interrupted';
 if(code==='QUOTA'||status===402)return 'quota';
 if(code==='AUTH'||[401,403].includes(status))return 'auth';
 if(code==='RATE_LIMIT'||status===429)return 'limit';
 if(code==='INVALID_REQUEST'||status===400)return 'invalid';
 if(code==='CONTEXT_WINDOW_EXCEEDED'||status===413)return 'size';
 if(code==='SERVER')return 'upstream';
 if(/^(NETWORK|TRANSPORT|CONNECTION_ERROR)/.test(code))return 'network';
 if(status===408||status===504)return 'timeout';
 if(status>=500&&status<600)return 'upstream';
 if(/^(ECONN|ENOTFOUND|EAI_AGAIN|ENET|EHOST|UND_ERR_SOCKET)/.test(code))return 'network';
 if(msg==='BACKGROUND_MODEL_NOT_READY')return 'route';
 if(msg==='BACKGROUND_INPUT_LIMIT')return 'size';
 if(msg==='MEME_SOURCE_EXPIRED')return 'expired';
 if(/^MEME_IMAGE_ADMISSION/.test(msg))return 'attachment';
 if(/^MEME_(DECODER|IMAGE_DECODE)/.test(msg))return 'image';
 if(/^MEME_STORAGE/.test(msg)||/^(ENOSPC|EROFS|EPERM|EACCES|EIO|EDQUOT)$/.test(code))return 'storage';
 if(/STALE_|LIFE_PROJECT_TITLE_CHANGED/.test(msg))return 'conflict';
 if(error instanceof SyntaxError||/^(INVALID_|MEME_REVIEW_SCHEMA)/.test(msg))return 'format';
 return stage==='request'?'model':stage==='decode'?'image':'unknown';
}
export function retryAfter(error,now){
 const ms=error?.providerRetryAfterMs;
 return Number.isFinite(ms)&&ms>0?now+Math.min(ms,86400000):0;
}
export function foregroundBusy(rt){
 return Boolean(rt.active?.size||rt.waitingTurns?.size||rt.expansion?.forumReader?.chatCount||
  [...(rt.jobs?.values()??[])].some(q=>q.some(job=>!job.proactive)));
}
const delays=[10,45,120,360];
export const detailLimit=delays.length+1;
export const canDetail=(e,now)=>/^a\d+$/.test(e.category)&&e.status==='planned'&&e.start>=now&&!e.type;
export function detailSchedule(day,now){
 const attempts=day?.detailAttempts??0;
 const retryAt=attempts>0&&attempts<detailLimit?(day.lastDetailAttempt??0)+delays[attempts-1]*60000:0;
 const reason=day?.detailFailure??(attempts?'legacy':null);
 const state=!day?'missing':day.detailStatus==='complete'?'complete':
  attempts>=detailLimit?'exhausted':!day.events?.some(e=>canDetail(e,now))?'ended':
  retryAt>now?'cooldown':'pending';
 return {state,attempts,limit:detailLimit,retryAt:state==='cooldown'?retryAt:null,
  reason:state!=='complete'&&reason?failureText(reason):null};
}
