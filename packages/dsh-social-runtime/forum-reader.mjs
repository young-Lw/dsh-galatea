import fs from 'node:fs';
import {dateKey,digest} from './expansion-common.mjs';
import {safePath} from './store.mjs';
import {loadControls} from './controls.mjs';
import {backgroundBudget} from './background-budget.mjs';
import {videoPreferences} from './interest-selection.mjs';
import {canonicalForumUrl,createForumReadingWeb} from './forum-reading-web.mjs';
import {publicTopic,readingPending,readingPolicy,readingState,writeReadingState} from './forum-reading.mjs';

// These public subjects are editorial vocabulary. A seed interest can rank a subject but never supply a private name.
const subjects={animation:'动画作画',games:'游戏设计',science:'科学实验',music:'音乐编曲',food:'烹饪技巧',outdoor:'户外观察',
 art:'绘画技法',reading:'文学阅读',technology:'数码技术',history:'历史考证'};
const outcomes={not_found:'withdrawn',restricted:'withdrawn',budget:'budget',revoked:'stopped',no_body:'no_body',source_conflict:'unavailable'};
const hasPage=(state,url)=>state.entries.some(r=>r.pages.some(p=>p.url===url));
const emptyPages=row=>{row.pages=[];delete row.followStatus;};

function idleSlot(exp){
 const now=exp.now(),rt=exp.rt,day=exp.diary.currentDay(now),snap=rt.life.snapshot(now);
 if(!day||!exp.diary.data.online||now-exp.diary.data.online.at>120000||snap.meal||snap.activity!=='发呆休息')return null;
 const active=day.events.filter(e=>e.start<=now&&now<e.end);
 if(active.length!==1)return null;
 const e=active[0];
 return e.activity==='发呆休息'&&e.interruptible===true&&!e.busy&&e.status==='active'&&!e.affectInterrupted&&
  !e.projectId&&!e.continuation&&!e.video&&!e.videoResume?e:null;
}

function sources(exp,policy,state,controls){
 const rt=exp.rt,video=rt.video?.data??{},available=k=>!policy.stopped.includes(k);
 const a=policy.assignment;
 if(a&&available(a.id)&&state.lastAssignment!==a.id&&!state.entries.some(r=>r.key===a.id)){
  return [{key:a.id,kind:'assigned',topic:a.topic,query:a.url?null:a.topic,url:a.url}];
 }
 if(controls.curiosityStrength===0)return [];
 const cards=rt.selfMemory?.curiosityCards?.('self',{videoState:video,external:true})??[];
 const picks=cards.filter(c=>c.scope==='self'&&c.sourceKind==='public-video'&&['material','open'].includes(c.status)&&
  publicTopic(c.topic)&&Array.isArray(c.terms)&&c.terms.length&&c.terms.every(publicTopic)).map(c=>({
   key:c.id,kind:'curiosity',topic:c.topic,question:c.question,query:c.terms.slice(0,3).join(' '),revision:c.revision,pauseRevision:c.pauseRevision
  }));
 const prefs=videoPreferences(rt.selfMemory?.data??{},[],video,controls,exp.now(),{publicOnly:true});
 for(const pref of prefs.rows.filter(r=>r.stable&&!r.cool)){
  const topic=subjects[pref.kind];if(!topic)continue;
  picks.push({key:'interest-'+pref.kind,kind:'interest',topic,query:topic+' 讨论'});
 }
 return picks.filter(p=>available(p.key)&&!state.entries.some(r=>r.key===p.key&&
  (r.revision??0)===(p.revision??0)&&r.at>=exp.now()-7*86400000));
}

function reserveDay(root,day,event){
 const dir=safePath(root,'forum-reading-days');fs.mkdirSync(dir,{recursive:true});
 try{fs.writeFileSync(safePath(dir,day+'.json'),JSON.stringify({event:digest(event)}),{flag:'wx'});}
 catch(e){if(e.code==='EEXIST')return false;throw e;}
 // Keep the newest 42 claims; window extends past the reading history and resists a clock rollback.
 const files=fs.readdirSync(dir).filter(n=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
 for(const old of files.slice(0,-42))if(old<day+'.json')fs.unlinkSync(safePath(dir,old));
 return true;
}

function recordPage(row,state,page,expected){
 if(!page||!canonicalForumUrl(expected)||page.url!==expected||typeof page.version!=='string'||!page.version||
    !Array.isArray(page.paragraphs))throw Object.assign(Error('source'),{code:'source_conflict'});
 const paragraphs=page.paragraphs.filter(b=>b&&typeof b.id==='string'&&b.id.length<=80&&typeof b.text==='string'&&b.text.trim())
  .slice(0,4).map(b=>({id:b.id,text:b.text.slice(0,360)}));
 if(!paragraphs.length)throw Object.assign(Error('empty'),{code:'no_body'});
 let status='read';
 for(const prior of state.entries){
  if(prior===row)continue;
  const same=prior.pages.find(p=>p.url===expected);
  if(!same)continue;
  if(same.version!==page.version){status='updated';prior.status='superseded';}
  else{if(status!=='updated')status='unchanged';prior.status='duplicate';}
  emptyPages(prior);
 }
 return {status,page:{url:expected,version:page.version,paragraphs}};
}
function withdraw(state,url,status='withdrawn'){
 for(const prior of state.entries)if(prior.pages.some(p=>p.url===url)){
  prior.status=status;emptyPages(prior);
 }
}
function followLink(page,pick,state){
 const tokens=pick.query?.split(' ').filter(t=>t.length>=2&&t!=='讨论')??[pick.topic];
 for(const link of page.links??[]){
  const url=canonicalForumUrl(link.url);
  if(url&&url!==page.url&&new URL(url).origin===new URL(page.url).origin&&!hasPage(state,url)&&
   typeof link.title==='string'&&tokens.some(t=>link.title.includes(t)))return url;
 }
 return null;
}

export class ForumReader{
 constructor(exp,{web}={}){
  this.exp=exp;this.root=exp.rt.cfg.root;this.web=web;this.running=false;
  try{
   const s=readingState(this.root);let changed=false;
   for(const r of s.entries)if(readingPending.has(r.status)){r.status='interrupted';emptyPages(r);changed=true;}
   if(changed)writeReadingState(this.root,s);
  }catch{this.damaged=true;}
 }
 controls(){const rt=this.exp.rt;return rt.cfg.adminRoot?(loadControls(rt.cfg.adminRoot)??rt.cfg.controls):rt.cfg.controls;}
 eligible(c){return c.forumReadingEnabled===true&&c.expandedLifeEnabled===true&&this.exp.ready()&&
  !this.exp.rt.active?.size&&!this.exp.rt.waitingTurns?.size&&!this.exp.rt.closed&&!this.exp.closed&&
  ![...(this.exp.rt.jobs?.values()??[])].some(queue=>queue.some(job=>!job.proactive));}
 async tick(){
  if(this.running||this.damaged||this.exp.rt.cfg.controls?.forumReadingEnabled!==true)return false;
  this.running=true;
  try{return await this.readActivity();}catch{return false;}finally{this.running=false;}
 }
 async readActivity(){
  const exp=this.exp,ctrl=this.controls();
  if(!this.eligible(ctrl))return false;
  const slot=idleSlot(exp);if(!slot)return false;
  const day=dateKey(exp.now()),state=readingState(this.root);
  if(state.entries.some(r=>r.day===day||r.event===slot.id))return false;
  const policy=readingPolicy(this.root),pick=sources(exp,policy,state,ctrl)[0];
  if(!pick||!reserveDay(this.root,day,slot.id))return false;
  const row={id:digest([day,slot.id,pick.key]),key:pick.key,day,event:slot.id,kind:pick.kind,at:exp.now(),topic:pick.topic,
   revision:pick.revision,question:pick.question??('大家怎样讨论'+pick.topic+'？'),status:pick.url?'reading':'searching',url:pick.url??null,pages:[]};
  const priorState={...state,entries:state.entries.slice()};
  state.entries=[...state.entries.slice(-39),row];if(pick.kind==='assigned')state.lastAssignment=pick.key;
  const save=()=>writeReadingState(this.root,state);
  save();
  this.web??=createForumReadingWeb(exp.rt);
  const signal=AbortSignal.any([exp.abort.signal,AbortSignal.timeout(50000)]);
  const current=()=>{
   try{
    const c=this.controls(),latest=readingPolicy(this.root);
    if(signal.aborted||!this.eligible(c)||idleSlot(exp)?.id!==slot.id||latest.stopped.includes(pick.key))return false;
    if(pick.kind==='assigned')return latest.assignment?.id===pick.key;
    return sources(exp,latest,priorState,c).some(p=>p.key===pick.key&&p.query===pick.query&&p.revision===pick.revision&&p.pauseRevision===pick.pauseRevision);
   }catch{return false;}
  };
  const check=()=>{
   if(!current())throw Object.assign(Error('stopped'),{code:'revoked'});
   if(!backgroundBudget(exp.data,this.controls(),{kind:'forum-reading',now:exp.now(),closed:exp.closed}).allowed)
    throw Object.assign(Error('budget'),{code:'budget'});
  };
  const options={turnId:'forum-'+row.id,signal,isCurrent:current};
  let opened=null;
  try{
   check();
   if(!row.url){
    const result=await this.web.search(pick.query,options);check();
    row.url=(result.urls??[]).map(canonicalForumUrl).find(Boolean)??null;
    row.status=row.url?'located':'no_results';save();
    if(!row.url)return true;
    if(hasPage(state,row.url)){row.status='duplicate';save();return true;}
   }
   check();row.status='reading';save();opened=row.url;
   const source=await this.web.read(opened,options);check();
   const main=recordPage(row,state,source,opened);
   row.pages=[main.page];row.status=main.status;
   const next=followLink(source,pick,state);
   if(next){
    try{
     check();const follow=await this.web.read(next,options);check();
     row.pages.push(recordPage(row,state,follow,next).page);row.followStatus='read';
    }catch(e){
     if(!current())throw e;
     row.followStatus=outcomes[e.code]??'unavailable';
     if(row.followStatus==='withdrawn')withdraw(state,next);
    }
   }
   if(!current())throw Object.assign(Error('stopped'),{code:'revoked'});
  }catch(e){
   row.status=!current()?'stopped':outcomes[e.code]??'unavailable';emptyPages(row);
   if(opened&&row.status==='withdrawn')withdraw(state,opened);
   if(opened&&row.status==='no_body')withdraw(state,opened,'superseded');
  }
  save();return true;
 }
}
