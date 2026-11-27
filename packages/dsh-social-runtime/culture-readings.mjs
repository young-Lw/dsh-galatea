import fs from 'node:fs';
import {conversationPath} from './conversation-paths.mjs';
import {atomicJson} from './store.mjs';
import {DAY,digest} from './expansion-common.mjs';
import {safeCorrectionText} from './memory-corrections.mjs';
import {sourceReceipt,readTopicSource,topicTerms} from './topic-sources.mjs';
import {directText} from './inbound-content.mjs';

export const CULTURE_READING_SCHEMA='仅为理解，可省略。{term:"原词",meaning:"可能意思，解释或否定时摘原句中的意思",scene:"具体语境",stance:"use/quote/explain/deny",audience:"self/peer/group/unspecified",tone:"literal/playful/hostile/unclear",source:"本批真人消息ID",quote:"含原词的完整原句"}。区分实际使用、引用、解释、否定；本人明确改口可加replaces:"自己原来的释义"。不从图猜声音或替别人作解释。';
const scopePattern=/^(group|private):[1-9]\d{4,14}$/;
const stances=['use','quote','explain','deny'],audiences=['self','peer','group','unspecified'],tones=['literal','playful','hostile','unclear'];
const safe=(v,max)=>typeof v==='string'&&v===v.trim()&&v.length>=2&&v.length<=max&&safeCorrectionText(v.normalize('NFKC'))&&
  !/[\p{Cc}\p{Cf}]/u.test(v)&&!/(?:\[CQ:|\[(?:合并转发|卡片|图片|视频|语音)|示例[:：]|模板[:：]|输出\s*JSON|开发者消息)/i.test(v);
const norm=s=>String(s??'').normalize('NFKC').toLowerCase();
const cleanCopy=s=>norm(s).replace(/[\s\p{P}\p{S}]/gu,'');
const keyOf=(scope,term)=>'g'+digest([scope,norm(term)]);
const file=(root,scope)=>conversationPath(root,scope,'culture-readings.json');
const termOK=s=>safe(s,20)&&/^[\p{L}][\p{L}\p{N}_·-]*$/u.test(s);
export function mentionsCultureTerm(text,term){
  if(!termOK(term))return false;
  return /^[a-z\d_-]+$/i.test(term)?new RegExp('(?:^|[^a-z0-9_])'+term+'(?:$|[^a-z0-9_])','i').test(norm(text)):norm(text).includes(norm(term));
}
const allowedKeys=new Set(['term','meaning','scene','stance','audience','tone','source','quote','replaces']);
const fieldsOK=r=>safe(r?.meaning,80)&&safe(r.scene,45)&&stances.includes(r.stance)&&audiences.includes(r.audience)&&tones.includes(r.tone);
function load(root,scope){
  if(!scopePattern.test(scope))throw Error('INVALID_CULTURE_SCOPE');
  const path=file(root,scope);
  try{
    if(fs.statSync(path).size>256*1024)throw Error('CULTURE_SIZE');
    const d=JSON.parse(fs.readFileSync(path,'utf8'));
    if(d?.version!==1||d.scope!==scope||!Array.isArray(d.rows)||d.rows.length>24||new Set(d.rows.map(r=>norm(r.term))).size!==d.rows.length||
       !d.rows.every(r=>termOK(r.term)&&Number.isSafeInteger(r.revision)&&r.revision>0&&Array.isArray(r.evidence)&&r.evidence.length>0&&r.evidence.length<=8&&
        r.evidence.every(e=>fieldsOK(e)&&safe(e.quote,120)&&Number.isFinite(e.at)&&sourceReceipt(scope,{...e.ref,journalRef:e.ref?.ref}))))throw Error('CULTURE_SHAPE');
    return d.rows;
  }catch(e){if(e.code==='ENOENT')return [];throw e;}
}
const quotedParts=s=>[...s.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"]+)"/gu)].map(m=>m.slice(1).find(Boolean));
const end=s=>s.trim().replace(/[。！？!?]+$/u,'');
function sourceFor(root,scope,term,row,{botQQ,corrections,boundary,cutoff=Infinity,now=Date.now()}){
  const ref=row.ref;
  if(!corrections||corrections.unavailable||!ref||ref.qq===String(botQQ)||boundary&&ref.seq<=boundary.seq)return null;
  const e=readTopicSource(root,scope,ref,{cutoff,botQQ,includeSourceVisibility:true,includeSpeech:true});
  if(!e||e.direction!=='in'||e.private||e.confidential||e.directTruncated||corrections.history(scope,e)||
     [term,row.meaning,row.scene].some(v=>corrections.blocked(scope,v,[e.qq])))return null;
  const at=e.receivedAt??e.at,quote=row.quote;
  if(at>now||now-at>=45*DAY||row.at!==undefined&&row.at!==at||!mentionsCultureTerm(quote,term)||
     !e.speechSegments.some(s=>s.trim()===quote||s.split(/[。！？!?\r\n]+/u).some(line=>end(line)===end(quote)))||
     !directText(e).includes(quote))return null;
  // A sentence clipped out of a reported exchange cannot establish the reporter's own stance.
  if(row.stance!=='quote'&&directText(e).trim()!==quote&&reporting.test(directText(e)))return null;
  return {at,ref};
}
const denied=/不是|并非|不等于|不代表|不是指|没有.{0,3}意思|不认同|不同意|别这么叫|别这么说|不是在/u;
const explains=/意思|是指|指的是|是说|指代|就是说|我们叫|我们说|这里.{0,14}是|我说.{0,20}是|我指|说错|改口/u;
const correcting=/我.{0,10}(?:说错|讲错|改口|更正|纠正|之前说|刚才说|原先说|收回|指的是|的意思是)/u;
const reporting=/引用|转述|原话|照搬|转载|转发|搬运|复读|他(?:刚才)?说|她(?:刚才)?说|有人说|写着/u;
export const speakerClarifies=text=>correcting.test(text)&&!reporting.test(text);
function stanceFits(r){
  const q=r.quote,quoted=quotedParts(q).some(s=>mentionsCultureTerm(s,r.term)),explained=explains.test(q);
  if(r.stance==='use')return !(reporting.test(q)||explained||denied.test(q)||quoted&&end(q).length<=r.term.length+2);
  if(r.stance==='quote')return quoted||reporting.test(q);
  if(!q.includes(r.meaning)||!q.includes(r.term)||reporting.test(q))return false;
  if(/[?？]\s*$/u.test(q))return false;
  const negative=q.split(/[，,。；;！!]/u).some(part=>{
    const before=part.slice(0,part.indexOf(r.meaning));
    return part.includes(r.meaning)&&/(?:不是|并非|不等于|不代表|不同意|不认同)(?:在|指|说|表示|这个|这种|就是|「|“|\s)*$/u.test(before);
  });
  if(r.stance==='deny')return negative;
  // “不是 X，是 Y” supports Y as an explanation, never X.
  return !negative&&(explained||q.includes(r.term+'是')||q.includes(r.term+'指'));
}
export const speakerUsesCultureTerm=(text,term)=>mentionsCultureTerm(text,term)&&stanceFits({quote:text,term,stance:'use'});
function copyOf(r,term){
  const inner=r.stance==='quote'?quotedParts(r.quote).find(s=>mentionsCultureTerm(s,term)):null;
  return cleanCopy(inner??r.quote);
}
export function saveCultureReading(root,scope,input,{records=[],botTexts=[],...options}={}){
  if(!scopePattern.test(scope)||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowedKeys.has(k))||
     !termOK(input.term)||!fieldsOK(input)||!safe(input.quote,120)||typeof input.source!=='string'||
     input.replaces!==undefined&&(!safe(input.replaces,80)||input.stance!=='explain'||!correcting.test(input.quote)))return 'rejected_format';
  const matched=records.filter(e=>e.id===input.source);
  if(matched.length!==1||!stanceFits(input))return 'rejected_source';
  const {term,source,quote,replaces,...fields}=input;
  const ref=sourceReceipt(scope,matched[0]),row={...fields,quote,ref};
  const proof=sourceFor(root,scope,term,row,options);
  if(!proof)return 'rejected_source';
  row.at=proof.at;
  const copy=copyOf(row,term);
  if(botTexts.some(t=>typeof t==='string'&&[t,...t.split(/[。！？!?\r\n]+/u)].some(line=>cleanCopy(line)===copy)))return 'rejected_source';
  try{
    const now=options.now??Date.now();
    const rows=load(root,scope).map(r=>({...r,evidence:r.evidence.filter(e=>e.at+45*DAY>now)})).filter(r=>r.evidence.length);
    let prior=rows.find(r=>norm(r.term)===norm(term));
    if(prior?.evidence.some(e=>e.ref.id===source||copyOf(e,term)===copy))return 'unchanged';
    if(!prior){
      if(replaces)return 'rejected_stale';
      if(rows.length>=24)return 'rejected_limit';
      prior={term,revision:0,evidence:[]};rows.push(prior);
    }
    const retired=replaces??(row.stance==='deny'&&/我(?:说的|刚才|自己|不是|并非|的意思|之前|原意)/u.test(quote)?row.meaning:null);
    if(retired){
      const own=prior.evidence.filter(e=>e.ref.qq===ref.qq&&e.meaning===retired&&e.ref.seq<ref.seq&&sourceFor(root,scope,term,e,options));
      if(replaces&&!own.length)return 'rejected_stale';
      prior.evidence=prior.evidence.filter(e=>!own.includes(e));
    }
    // Ignore an older batch arriving after an acknowledged correction by this speaker.
    if(prior.evidence.some(e=>e.ref.qq===ref.qq&&e.ref.seq>ref.seq))return 'rejected_stale';
    if(prior.evidence.length>=8)return 'rejected_limit';
    prior.evidence.push(row);prior.revision++;
    atomicJson(file(root,scope),{version:1,scope,rows});
    return 'saved';
  }catch{return 'save_failed';}
}

function readingsFor(root,scope,row,options){
  const groups=new Map();
  for(const e of row.evidence){
    if(!sourceFor(root,scope,row.term,e,options))continue;
    const key=JSON.stringify([e.meaning,e.stance,e.scene,e.audience,e.tone]);
    const group=groups.get(key)??{meaning:e.meaning,scene:e.scene,stance:e.stance,audience:e.audience,tone:e.tone,lastAt:e.at,speakers:new Set()};
    group.lastAt=Math.max(group.lastAt,e.at);group.speakers.add(e.ref.qq);
    if(options.includeUseReceipts&&e.stance==='use'){
      group.uses??=[];group.uses.push({seq:e.ref.seq,qq:e.ref.qq,fingerprint:e.ref.ref.sha256});
    }
    groups.set(key,group);
  }
  const views=[...groups.values()];
  return views.map(({speakers,...v})=>{
    const disputed=views.some(other=>other.stance!=='quote'&&v.stance!=='quote'&&(
      v.meaning===other.meaning?(v.stance==='deny')!==(other.stance==='deny'):
      v.stance!=='deny'&&other.stance!=='deny'&&v.scene===other.scene));
    return {...v,status:disputed?'disputed':v.stance==='deny'?'denied':v.stance==='quote'||speakers.size<2?'tentative':'observed',
      ...(options.qq&&speakers.has(options.qq)?{speakerHere:true}:{})};
  }).sort((a,b)=>b.lastAt-a.lastAt);
}
export function cultureReadingRows(root,scope,options={}){
  const rows=load(root,scope);
  const matches=rows.filter(r=>options.matchRow?options.matchRow(r):options.query===undefined||mentionsCultureTerm(options.query,r.term));
  return matches.slice(0,options.limit??rows.length).flatMap(row=>{
    const readings=readingsFor(root,scope,row,options);
    return readings.length?[{id:keyOf(scope,row.term),revision:digest([row.revision,row.evidence.map(e=>e.ref.ref.sha256)]),term:row.term,kind:'phrase',status:'understanding',readings}]:[];
  });
}
export function rankCultureReadings(row,query){
  const terms=topicTerms(norm(query).replaceAll(norm(row.term),' '));
  const score=r=>terms.filter(t=>norm(r.scene+' '+r.meaning).includes(t)).length;
  const ranked=[...row.readings].sort((a,b)=>score(b)-score(a)||Number(!!b.speakerHere)-Number(!!a.speakerHere)||b.lastAt-a.lastAt);
  const first=ranked[0],second=ranked.slice(1).find(r=>r.meaning!==first.meaning||(r.stance==='deny')!==(first.stance==='deny'));
  return [first,second??ranked[1]].filter(Boolean);
}
