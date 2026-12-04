import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {safePath,atomicJson} from './store.mjs';
import {interestTerm} from './identity.mjs';
import {canonicalForumUrl} from './forum-reading-web.mjs';

const FILE='forum-reading.json', POLICY='forum-reading-control.json';
const blank=()=>({version:1,entries:[]});
const initial=()=>({version:1,assignment:null,stopped:[]});
export const readingPending=new Set(['searching','located','reading']);
const stages=new Set([...readingPending,'read','updated','unchanged','duplicate','no_results','no_body','unavailable','budget','stopped','interrupted','withdrawn','superseded']);
function read(root,file,make,valid){
 const target=safePath(root,file);
 try{
  if(fs.statSync(target).size>512*1024)throw Error('Forum ledger too large');
  const data=JSON.parse(fs.readFileSync(target,'utf8'));
  if(data.version!==1||!valid(data))throw Error('Forum ledger invalid');
  return data;
 }catch(e){if(e.code==='ENOENT')return make();throw e;}
}
export function readingState(root){
 return read(root,FILE,blank,s=>Array.isArray(s.entries)&&s.entries.length<=40&&s.entries.every(e=>
  e&&typeof e.id==='string'&&typeof e.key==='string'&&typeof e.topic==='string'&&Number.isFinite(e.at)&&stages.has(e.status)&&
  Array.isArray(e.pages)&&e.pages.length<=2&&e.pages.every(p=>canonicalForumUrl(p.url)===p.url&&typeof p.version==='string'&&
   Array.isArray(p.paragraphs)&&p.paragraphs.length<=4&&p.paragraphs.every(b=>typeof b.id==='string'&&typeof b.text==='string'))));
}
export function writeReadingState(root,state){
 const policy=readingPolicy(root);
 for(const r of state.entries)if(policy.stopped.includes(r.key)){r.status='stopped';r.pages=[];delete r.followStatus;}
 atomicJson(safePath(root,FILE),state);
}
export function readingPolicy(root){
 return read(root,POLICY,initial,p=>Array.isArray(p.stopped)&&p.stopped.length<=256&&p.stopped.every(k=>typeof k==='string')&&
  (p.assignment===null||typeof p.assignment?.id==='string'&&typeof p.assignment.topic==='string'&&
    (!p.assignment.url||p.assignment.url===canonicalForumUrl(p.assignment.url))));
}
export function publicTopic(s){
 return typeof s==='string'&&interestTerm(s)&&!/(?:群名|群号|群聊|内部称呼|微信|QQ号|\d{5,}|https?|cookie|token|bearer)/iu.test(s.normalize('NFKC'));
}
export function saveForumReadingControl(root,command){
 try{
  const policy=readingPolicy(root),state=readingState(root);
  if(command?.action==='assign'){
   if(typeof (command.url??'')!=='string'||typeof (command.topic??'')!=='string')return false;
   const raw=(command.url??'').trim(),url=raw?canonicalForumUrl(raw):null,topic=(command.topic??'').normalize('NFKC').trim();
   if(raw&&!url||topic&&!publicTopic(topic)||!url&&!topic)return false;
   // A new explicit commission has its own identity, including when the owner requests a later recheck.
   policy.assignment={id:randomUUID(),topic:topic||new URL(url).hostname,url};
  }else if(command?.action==='stop'){
   const row=state.entries.find(e=>e.id===command.id),key=row?.key??command.id;
   if(!key||!row&&policy.assignment?.id!==key)return false;
   if(policy.assignment?.id===key)policy.assignment=null;
   // A dismissed automatic question must not resurface after old reading rows age out.
   if(!policy.stopped.includes(key)){
    if(policy.stopped.length>=256)return false;
    policy.stopped.push(key);
   }
  }else return false;
  atomicJson(safePath(root,POLICY),policy);return true;
 }catch{return false;}
}
export function forumReadingView(root){
 try{
  const state=readingState(root),policy=readingPolicy(root);
  const entries=state.entries.slice().reverse().map(row=>{
   const stopped=policy.stopped.includes(row.key);
   const paragraphs=stopped?[]:row.pages.flatMap(p=>p.paragraphs.map(b=>({...b,url:p.url})));
   const status=stopped?'stopped':row.status;
   const uncertain=paragraphs.length?(row.kind==='curiosity'?'这次带着「'+row.question+'」读帖。当前答案见「兴趣问题与看法」。':'资料只代表当时所读段落。待核实：'+row.question):
    status==='duplicate'?'重复来源未增加例证。':'本次没有可采用的正文。';
   return {id:row.id,topic:row.topic,url:canonicalForumUrl(row.url),status,at:row.at,paragraphs,uncertain,
    ...(row.followStatus?{followStatus:row.followStatus}:{})};
  });
  const entry=policy.assignment&&state.entries.find(r=>r.key===policy.assignment.id);
  const active=policy.assignment&&(entry?readingPending.has(entry.status):state.lastAssignment!==policy.assignment.id);
  return {available:true,assignment:active?policy.assignment:null,entries};
 }catch{return {available:false,assignment:null,entries:[]};}
}
