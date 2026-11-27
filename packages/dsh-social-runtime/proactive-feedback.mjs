// Feedback measures a particular confirmed post. Quiet/ambiguous windows are unscored.
import crypto from 'node:crypto';
const DAY=86400000,MINUTE=60000;
export const FEEDBACK_PROTOCOL='feedback:{post:"本轮feedbackPosts的ID",kind:"answered/unrelated/uncertain",evidence:["本批本人外层消息ID"]}；可选，只判断这些消息是否回应了这一条主动发言，单凭@角色不能当接话；另起话题选unrelated，含糊选uncertain。没有资料就省略，不推测冷场原因。';
export function observeFeedback(posts,e){
 if(e?.direction!=='in'||!e.id)return false;
 let changed=false;
 for(const p of posts){
  const at=e.receivedAt??e.at;
  if(p.version!==2||at<p.at||at>p.until||p.engaged===true||p.observations.some(x=>x.id===e.id))continue;
  if(e.replyToMessageId&&p.messageIds.includes(String(e.replyToMessageId))){p.engaged=true;p.outcome='answered';p.checkedAt=at;changed=true;continue;}
  if(p.observations.length>=32){p.overflow=true;p.observations.shift();}
  p.observations.push({id:e.id,at,judgment:'unknown'});changed=true;
 }return changed;
}
export function newFeedbackPost({at,messageIds=[],evidence=[],text='',through=0,windowMinutes=30,origin='scheduled'}){
 messageIds=[...new Set(messageIds.map(String).filter(v=>/^-?\d{1,20}$/.test(v)))].slice(0,8);
 if(!messageIds.length)return null;
 return{version:2,id:crypto.createHash('sha256').update(JSON.stringify([at,messageIds])).digest('hex').slice(0,24),at,through,until:at+windowMinutes*MINUTE,messageIds,evidence,text:String(text).slice(0,120),origin,observations:[],engaged:null,outcome:'pending'};
}
export function feedbackCandidates(posts,now,{cutoff=Infinity,boundary}={}){
 return posts.filter(p=>{
  const inGeneration=!boundary||(p.through>0?p.through>boundary.seq:p.at>boundary.at);
  return inGeneration&&p.version===2&&p.engaged!==true&&now-p.at<DAY&&(p.through??0)<=cutoff;
 }).slice(-2).map(p=>({id:p.id,text:p.text,at:p.at}));
}
export function proposeFeedback(v,{posts,shown,actual}){
 if(!v||typeof v!=='object'||Object.keys(v).some(k=>!['post','kind','evidence'].includes(k))||!['answered','unrelated','uncertain'].includes(v.kind)||!Array.isArray(v.evidence)||!v.evidence.length||v.evidence.length>4)return null;
 const post=posts.find(p=>p.version===2&&p.id===v.post);
 if(!post||!shown.some(p=>p.id===v.post)||v.evidence.some(id=>!actual.some(e=>e.id===id)||!post.observations.some(e=>e.id===id)))return null;
 return{post:v.post,kind:v.kind,evidence:[...new Set(v.evidence)]};
}
export function commitFeedback(posts,v){
 const p=posts.find(p=>p.id===v.post);if(!p||p.engaged===true)return false;
 for(const o of p.observations)if(v.evidence.includes(o.id))o.judgment=v.kind;
 if(v.kind==='answered'){p.engaged=true;p.outcome='answered';}return true;
}
export function settleFeedback(posts,now){
 for(const p of posts){
  if(p.version!==2||p.engaged===true||now<p.until)continue;
  const obs=p.observations,prior=p.outcome;
  if(!obs.length){p.outcome='quiet';p.engaged=null;}
  else if(!p.overflow&&obs.length>=2&&obs.every(o=>o.judgment==='unrelated')){p.outcome='unanswered';p.engaged=false;}
  else{p.outcome='uncertain';p.engaged=null;}
  if(p.outcome!==prior)p.checkedAt=now;
 }return posts.filter(p=>now-p.at<14*DAY).slice(-12);
}
export function feedbackSummary(posts,config,now){
 const visible=settleFeedback(structuredClone(posts),now);
 // Old boolean-only judgments have no attributable observations. Preserve, do not score.
 const judged=visible.filter(p=>p.version===2&&p.engaged!==null).slice(-Math.max(4,config.feedbackSilenceThreshold));
 const silent=judged.length>=config.feedbackSilenceThreshold&&judged.slice(-config.feedbackSilenceThreshold).every(p=>p.engaged===false);
 return{posts:visible.length,judged:judged.length,answered:judged.filter(p=>p.engaged).length,quiet:visible.filter(p=>p.outcome==='quiet').length,uncertain:visible.filter(p=>p.outcome==='uncertain').length,pending:visible.filter(p=>p.version===2&&p.outcome==='pending').length,legacy:visible.filter(p=>p.version!==2).length,factor:silent?config.feedbackReduction:1,origins:{scheduled:visible.filter(p=>p.origin==='scheduled').length,chatter:visible.filter(p=>p.origin==='chatter').length}};
}
export function feedbackAllows(key,id,factor){return factor>=1||parseInt(crypto.createHash('sha256').update(key+':'+id).digest('hex').slice(0,8),16)/0x100000000<factor;}
