// The model chooses semantic relationships; code checks scope, evidence and revision.
import crypto from 'node:crypto';
const DAY=86400000;
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24);
const clean=(v,n)=>typeof v==='string'&&v.length<=n&&!/[<>\x00-\x1f]/.test(v);
export const topicStatus=t=>t.status??'active';
export function proposeTopic(f,{key,qq,topics,visibleTopics,visible,actual,sourceRecords,evolving=true}){
 if(!f||typeof f!=='object'||Array.isArray(f)||Object.keys(f).some(k=>!['id','action','topic','anchors','question','result','discussion'].includes(k)))return null;
 // For a close operation the enclosing effect has already validated actual sources.
 // Missing anchors may use those exact inputs, never a model-supplied file or old message.
 if(f.anchors===undefined&&f.id&&['resolve','drop'].includes(f.action))f={...f,anchors:actual.map(e=>e.id).slice(-4)};
 if(!Array.isArray(f.anchors)||!f.anchors.length||f.anchors.length>4||new Set(f.anchors).size!==f.anchors.length||f.anchors.some(id=>![...visible,...actual].some(e=>e.id===id)))return null;
 const explicit=f.action!==undefined||f.id!==undefined;
 if(explicit&&!evolving)return null;
 const action=f.action??'open';
 if(!['open','update','resolve','drop','reopen'].includes(action)||f.question!==undefined&&!clean(f.question,70)||f.result!==undefined&&!clean(f.result,90))return null;
 let prior;
 if(f.id){
  prior=topics.find(t=>t.id===f.id);
  // A model cannot mutate an unseen thread, even if it guesses a valid ID.
  const shown=visibleTopics.find(t=>t.id===f.id);
  if(!prior||!shown||(shown.revision??0)!==(prior.revision??0)||!actual.some(e=>f.anchors.includes(e.id)))return null;
 }else if(action!=='open')return null;
 if(action==='open'&&f.id||['update','resolve','drop'].includes(action)&&topicStatus(prior)!=='active'||action==='reopen'&&topicStatus(prior)==='active')return null;
 if(!prior&&!explicit)prior=topics.find(t=>t.topic===f.topic&&topicStatus(t)==='active'&&(t.qq===qq||(t.participants??[]).includes(qq)));
 if(!prior&&!explicit&&topics.some(t=>t.topic===f.topic&&topicStatus(t)!=='active'&&(t.qq===qq||(t.participants??[]).includes(qq))))return null;
 if(!prior&&(!clean(f.topic,90)||!f.topic.trim())||f.topic!==undefined&&(!clean(f.topic,90)||!f.topic.trim()))return null;
 const through=Math.max(0,...actual.map(e=>e.seq??0));
 if(prior&&(prior.through??0)>through)return null;
 const evidence=actual.map(e=>e.id),related=sourceRecords.filter(e=>f.anchors.includes(e.id));
 return{action,requiresEvolution:explicit,expectedRevision:prior?.revision??0,id:prior?.id??hash([key,evidence]),topic:f.topic??prior.topic,
  anchors:f.anchors,question:['resolve','drop'].includes(action)?'':f.question??prior?.question??'',
  result:['resolve','drop'].includes(action)?f.result??'':action==='reopen'?'':prior?.result??'',
  participants:[...new Set([...(prior?.participants??[]),qq,...related.map(e=>e.qq)])].filter(q=>/^[1-9]\d{4,14}$/.test(q)).slice(0,8),through,
  status:action==='resolve'?'resolved':action==='drop'?'dropped':'active',evidence,qq:prior?.qq??qq};
}
export function commitTopic(topics,p,{at,retentionDays}){
 const old=topics.find(t=>t.id===p.id);
 if((old?.revision??0)!==p.expectedRevision||(old?.through??0)>p.through)return false;
 const {action,requiresEvolution,expectedRevision,...record}=p;
 const next={...old,...record,at,createdAt:old?.createdAt??old?.at??at,revision:(old?.revision??0)+1};
 const rest=topics.filter(t=>t.id!==p.id&&at-t.at<retentionDays*DAY);
 // Keep a small closed history so a solved question does not become pending again.
 const all=[next,...rest];topics.splice(0,topics.length,...all.filter(t=>topicStatus(t)==='active').slice(0,3),...all.filter(t=>topicStatus(t)!=='active').slice(0,6));
 return true;
}
