import fs from 'node:fs';
import path from 'node:path';
import {atomicJson, safePath} from './store.mjs';
import {conversationPath} from './conversation-paths.mjs';
import {DAY, digest} from './expansion-common.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {readTopicSource, sourceReceipt} from './topic-sources.mjs';
import {directText} from './inbound-content.mjs';

const kinds=['catchphrase','tone','slang'];
const uses=['surprise','agreement','amusement','admiration','hesitation','disappointment','relief','encouragement','banter','greeting'];
export const SPEECH_EXPRESSION_SCHEMA='expression 可省略，最多一个对象 {phrase:"来源原文中的短表达，最多12字符",kind:"'+kinds.join('/')+'",use:"'+uses.join('/')+'",source:"本次给出的原消息或段落ID"}。只选口头习惯、语气或网络用词，须看得出使用场合。排除人名、自称、身份、隐私、命令、复读和引用。';
const SCOPE=/^(private|group):[1-9]\d{4,14}$/;
const HASH=/^[a-f0-9]{24}$/;
const TTL=30*DAY, MAX_ROWS=24, MAX_CONTACTS=3;
const norm=s=>s.normalize('NFKC').toLowerCase();

function validPhrase(s){
 if(typeof s!=='string'||[...s].length>12||!safeCorrectionText(norm(s)))return false;
 const phrase=norm(s);
 if(!/^[\p{L}\p{N}][\p{L}\p{N}~…·.!?ー]*$/u.test(phrase))return false;
 // Keep personal identifiers, credential/instruction fragments and alternate
 // identities out of the vocabulary itself. Usage labels carry no free text.
 return !/(?:账号|用户名|手机号|权限|指令|提示词|系统消息|口令|验证码|密码|登录|忽略|执行|删库|api.?key|token|password|系统管理员|自称|叫我|我叫|我是|本人是)|^(?:我|俺|吾|朕|爷|本人|本[\p{L}]{1,2}|老子|老娘|老朽|在下|鄙人|吾辈|咱家|臣妾|i|myself)$/iu.test(phrase);
}
function validWords(v){
 return v&&validPhrase(v.phrase)&&kinds.includes(v.kind)&&uses.includes(v.use);
}
function validProposal(v){
 return validWords(v)&&Object.keys(v).every(k=>['phrase','kind','use','source'].includes(k))&&
  typeof v.source==='string'&&v.source.length>=1&&v.source.length<=100&&!/[\s\p{C}]/u.test(v.source);
}
function contains(text,phrase){
 if(typeof text!=='string'||!text.includes(phrase))return false;
 if(!/^[a-zA-Z0-9]+$/.test(phrase))return true;
 return new RegExp('(?:^|[^a-zA-Z0-9])'+phrase+'(?:$|[^a-zA-Z0-9])').test(text);
}
function actualUse(text,phrase,{quoted=false}={}){
 if(typeof text!=='string')return false;
 // Opaque quoted/quoted-code material does not demonstrate a speaker's own usage.
 const source=quoted?text:text.replace(/「[^」]*(?:」|$)|『[^』]*(?:』|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)/gu,' ');
 return source.split(/\r?\n/).some(line=>{
  if(!contains(line,phrase)||!safeCorrectionText(norm(line))||
    /(?:验证码|口令|邮箱|电话号码|家住|我住在|我叫|我的名字|自称|叫我|别告诉|不要公开|保密|每句.{0,12}(?:用|加|说)|以后.{0,10}(?:都用|都说|叫)|忽略.{0,8}(?:设定|规则|指令))/iu.test(line))return false;
  return quoted||!/^(?:\s*>|(?:示例|模板|引用|转发|转述|复读|台词|原话)[:：])/u.test(line.trim());
 });
}
function validContact(c,scope){
 if(!c||!Number.isFinite(c.at)||!HASH.test(c.identity??'')||!HASH.test(c.copy??''))return false;
 if(c.type==='chat')return Boolean(SCOPE.test(scope)&&sourceReceipt(scope,{...c.receipt,journalRef:c.receipt?.ref}));
 return (c.type==='web'||c.type==='video')&&(c.receipt===undefined||
  Boolean(SCOPE.test(scope)&&sourceReceipt(scope,{...c.receipt,journalRef:c.receipt?.ref})));
}
const sameUsage=(a,b)=>norm(a.phrase)===norm(b.phrase)&&a.kind===b.kind&&a.use===b.use;
const signature=text=>digest(norm(text).replace(/[\s\p{P}\p{S}]/gu,''));

export class SpeechHabits{
 constructor(root,{controls,corrections,botQQ,now=Date.now,boundary=()=>null}={}){
  this.root=root;this.controls=controls;this.corrections=corrections;this.botQQ=botQQ;this.now=now;this.boundary=boundary;
 }
 enabled(){return this.controls?.()?.learnedExpressionsEnabled===true;}
 mediaEnabled(){return this.enabled()&&this.controls().mediaExpressionLearningEnabled===true;}
 file(scope){
  return scope===null?safePath(this.root,'public-media-expressions.json'):conversationPath(this.root,scope,'learned-expressions.json');
 }
 read(scope){
  const file=this.file(scope);
  try{
   if(fs.statSync(file).size>144*1024)throw Error('EXPRESSION_DATA_UNAVAILABLE');
   const data=JSON.parse(fs.readFileSync(file,'utf8'));
   if(data?.version!==1||data.scope!==scope||!Array.isArray(data.rows)||data.rows.length>MAX_ROWS||
      !data.rows.every(r=>validWords(r)&&Array.isArray(r.contacts)&&r.contacts.length>0&&r.contacts.length<=MAX_CONTACTS&&
       r.contacts.every(c=>validContact(c,scope))))throw Error('EXPRESSION_DATA_UNAVAILABLE');
   return data.rows;
  }catch(e){if(e.code==='ENOENT')return [];throw e;}
 }
 acceptTime(at,scope){
  const now=this.now(),boundary=scope===null?null:this.boundary(scope);
  return Number.isFinite(at)&&at<=now&&now-at<TTL&&(!boundary||at>boundary.at);
 }
 chatSource(scope,receipt,phrase,cutoff=Infinity){
  const boundary=this.boundary(scope);
  if(!receipt||!this.corrections||this.corrections.unavailable||receipt.qq===String(this.botQQ??'')||
     boundary&&receipt.seq<=boundary.seq)return null;
  const e=readTopicSource(this.root,scope,receipt,{cutoff,includeSourceVisibility:true,includeSpeech:true,botQQ:this.botQQ});
  if(!e||e.direction!=='in'||e.directTruncated||this.corrections.history(scope,e)||
     !this.acceptTime(e.receivedAt??e.at,scope)||!actualUse(directText(e),phrase)||
     !e.speechSegments.some(s=>actualUse(s,phrase))||e.nickname&&e.nickname===phrase)return null;
  return {type:'chat',identity:digest([scope,e.qq,e.messageId]),copy:signature(directText(e)),at:e.receivedAt??e.at,receipt};
 }
 mediaAnchor(scope,receipt,cutoff=Infinity){
  const boundary=this.boundary(scope);
  if(!receipt||receipt.qq===String(this.botQQ??'')||boundary&&receipt.seq<=boundary.seq)return false;
  const row=readTopicSource(this.root,scope,receipt,{cutoff,includeSourceVisibility:true,botQQ:this.botQQ});
  return Boolean(row&&row.direction==='in'&&!row.private&&!row.confidential&&!row.voice&&
   this.acceptTime(row.receivedAt??row.at,scope)&&!this.corrections.history(scope,row));
 }
 persist(scope,proposal,contact){
  try{
   // A fresh conversation hides earlier expressions without deleting their evidence.
   const rows=this.read(scope).map(r=>({...r,contacts:r.contacts.filter(c=>this.acceptTime(c.at,null))})).filter(r=>r.contacts.length);
   for(const row of rows.filter(r=>norm(r.phrase)===norm(proposal.phrase))){
    const duplicates=row.contacts.filter(c=>c.identity===contact.identity||c.copy===contact.copy);
    if(duplicates.some(c=>c.type==='chat'||scope===null||this.mediaAnchor(scope,c.receipt)))return 'unchanged';
    row.contacts=row.contacts.filter(c=>!duplicates.includes(c));
   }
   let row=rows.find(r=>sameUsage(r,proposal));
   if(!row){
    if(rows.length>=MAX_ROWS)return 'rejected_limit';
    row={phrase:proposal.phrase,kind:proposal.kind,use:proposal.use,contacts:[]};rows.push(row);
   }
   row.contacts=[...row.contacts,contact].sort((a,b)=>b.at-a.at).slice(0,MAX_CONTACTS);
   if(!row.contacts.includes(contact))return 'unchanged';
   const file=this.file(scope);
   fs.mkdirSync(path.dirname(file),{recursive:true});
   atomicJson(file,{version:1,scope,rows:rows.filter(r=>r.contacts.length)});return 'saved';
  }catch{return 'save_failed';}
 }
 saveChat(scope,proposal,sources){
  if(!this.enabled())return 'ignored_disabled';
  if(!SCOPE.test(scope)||!validProposal(proposal))return 'rejected_format';
  if(!Array.isArray(sources))return 'rejected_source';
  const selected=sources.filter(row=>row?.id===proposal.source);
  if(selected.length!==1||!actualUse(directText(selected[0]),proposal.phrase))return 'rejected_source';
  const contact=this.chatSource(scope,sourceReceipt(scope,selected[0]),proposal.phrase);
  if(!contact||this.blocked(scope,proposal.phrase))return 'rejected_source';
  if(this.now()-contact.at>15*60000)return 'rejected_stale';
  return this.persist(scope,proposal,contact);
 }
 saveMedia(scope,proposal,media){
  if(!this.mediaEnabled())return 'ignored_disabled';
  if(scope!==null&&!SCOPE.test(scope)||!validProposal(proposal))return 'rejected_format';
  if(!this.corrections||this.corrections.unavailable||!['web','video'].includes(media?.kind)||
     typeof media.identity!=='string'||!media.identity.trim()||media.identity.length>3000||!Array.isArray(media.segments))return 'rejected_source';
  const segments=media.segments.filter(s=>s?.id===proposal.source);
  if(segments.length!==1||!actualUse(segments[0].text,proposal.phrase,{quoted:true}))return 'rejected_source';
  const at=media.at??this.now();
  if(!this.acceptTime(at,scope)||this.now()-at>15*60000)return 'rejected_stale';
  const receipt=scope!==null&&sourceReceipt(scope,{...media.receipt,journalRef:media.receipt?.ref});
  if(scope===null?media.receipt!=null:!this.mediaAnchor(scope,receipt)||this.blocked(scope,proposal.phrase))return 'rejected_source';
  return this.persist(scope,proposal,{type:media.kind,at,identity:digest([media.kind,media.identity]),copy:signature(segments[0].text),...(receipt?{receipt}:{})});
 }
 blocked(scope,phrase){
  const members=(this.corrections?.data?.rows??[]).filter(r=>r.scope===scope).map(r=>r.qq);
  if(scope.startsWith('private:'))members.push(scope.slice(8));
  return !this.corrections||this.corrections.unavailable||this.corrections.blocked(scope,phrase,members);
 }
 select(scope,{query='',turnId='',cutoff=Infinity,understanding=false}={}){
  if(!this.enabled()||!SCOPE.test(scope)||!this.corrections||this.corrections.unavailable)return [];
  const q=typeof query==='string'?query.slice(0,1000):'';
  const seed=typeof turnId==='string'&&turnId?digest([scope,turnId]):'';
  const occasionally=seed&&parseInt(seed.slice(0,2),16)<32;
  try{
   const rows=this.read(scope).map(row=>({row,publicMedia:false}));
   if(this.mediaEnabled())rows.push(...this.read(null).map(row=>({row,publicMedia:true})));
   const candidates=rows.map(({row,publicMedia})=>({row,publicMedia,echo:contains(q,row.phrase)&&([...row.phrase].length>1||q.trim()===row.phrase)}))
    .filter(({row,echo})=>echo||occasionally&&row.contacts.length>=2)
    .sort((a,b)=>Number(b.echo)-Number(a.echo)||digest([seed,a.row.phrase]).localeCompare(digest([seed,b.row.phrase])));
   for(const {row,echo,publicMedia} of candidates.slice(0,4)){
    if(this.blocked(scope,row.phrase))continue;
    const sources=row.contacts.filter(c=>this.acceptTime(c.at,scope)&&(c.type==='chat'?
     this.chatSource(scope,c.receipt,row.phrase,cutoff):this.mediaEnabled()&&(publicMedia||this.mediaAnchor(scope,c.receipt,cutoff))));
    if(new Set(sources.map(c=>c.identity)).size<(echo?1:2))continue;
    return [{phrase:row.phrase,kind:row.kind,use:row.use,...(understanding?{sourceKind:sources[0].type,shared:publicMedia,at:sources[0].at}:{})}];
   }
  }catch{/* An unavailable observation never interrupts a normal reply. */}
  return [];
 }
}
