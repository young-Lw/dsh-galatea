import {FACT_PROOF_VERSION} from './event-facts.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {ReminderStore} from './reminder-store.mjs';
import {normalizeReminderSchedule,reminderOccurrence} from './reminder-schedule.mjs';
import {canonicalFeedUrl,publicFeedEntryLink} from './feed-reader.mjs';
import {canonicalBiliSpace} from './bili-upload-reader.mjs';
import {pageConditionLabel,validPageCondition} from './page-watch.mjs';

const MIN=60_000, DAY=1440*MIN, LEASE=2*MIN, UNKNOWN_AFTER=5*MIN;
const QQ=/^[1-9]\d{4,14}$/, ID=/^fw_[0-9a-f]{20}$/;
const nonce=()=>randomBytes(10).toString('hex');
const decisionId=(owner,scope)=>QQ.test(owner) && (scope==='private:'+owner || /^group:[1-9]\d{4,14}$/.test(scope));
const actorOK=a=>a && QQ.test(a.account) && decisionId(a.owner,a.scope);
const clean=(s,max)=>typeof s==='string' && s.length<=max && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s);
const selectRow=(db,id)=>db.prepare('SELECT * FROM fw_tasks WHERE id=?').get(id);
const schema=`
CREATE TABLE IF NOT EXISTS fw_tasks (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT NOT NULL, sourceId TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active', createdAt INTEGER NOT NULL,
 url TEXT NOT NULL, mode TEXT NOT NULL, filter TEXT NOT NULL, titleContains TEXT NOT NULL, schedule TEXT, checkSchedule TEXT,
 intervalMinutes INTEGER NOT NULL, wording TEXT NOT NULL, endAt INTEGER, nextCheckAt INTEGER, nextDigestAt INTEGER,
 notBefore INTEGER NOT NULL, baseline INTEGER NOT NULL DEFAULT 0, dormant INTEGER NOT NULL DEFAULT 0,
 checkToken TEXT, claimedAt INTEGER, lastCheckAt INTEGER, lastSuccessAt INTEGER, failures INTEGER NOT NULL DEFAULT 0,
 lastResult TEXT NOT NULL DEFAULT 'pending', lastError TEXT, checks INTEGER NOT NULL DEFAULT 0,
 UNIQUE(owner,scope,sourceId));
CREATE TABLE IF NOT EXISTS fw_source_choices (
 owner TEXT NOT NULL, scope TEXT NOT NULL, sourceId TEXT NOT NULL, sourceSeq INTEGER NOT NULL,
 expires INTEGER NOT NULL, proposal TEXT NOT NULL, selected INTEGER, taskId TEXT,
 PRIMARY KEY(owner,scope));
CREATE INDEX IF NOT EXISTS fw_checks_due ON fw_tasks(status,nextCheckAt);
CREATE TABLE IF NOT EXISTS fw_entries (
 seq INTEGER PRIMARY KEY, taskId TEXT NOT NULL REFERENCES fw_tasks(id), itemId TEXT NOT NULL, fingerprint TEXT NOT NULL,
 title TEXT NOT NULL, link TEXT NOT NULL, kind TEXT, decision TEXT NOT NULL, at INTEGER NOT NULL,
 queued INTEGER NOT NULL DEFAULT 0, batch INTEGER, UNIQUE(taskId,itemId,fingerprint));
CREATE INDEX IF NOT EXISTS fw_queued ON fw_entries(taskId,queued,at);
CREATE TABLE IF NOT EXISTS fw_heads (
 taskId TEXT NOT NULL REFERENCES fw_tasks(id), itemId TEXT NOT NULL, fingerprint TEXT NOT NULL,
 PRIMARY KEY(taskId,itemId));
CREATE TABLE IF NOT EXISTS fw_review (
 taskId TEXT NOT NULL REFERENCES fw_tasks(id), itemId TEXT NOT NULL, title TEXT NOT NULL,
 PRIMARY KEY(taskId,itemId));
CREATE TABLE IF NOT EXISTS fw_batches (
 seq INTEGER PRIMARY KEY, taskId TEXT NOT NULL REFERENCES fw_tasks(id), revision INTEGER NOT NULL,
 token TEXT NOT NULL UNIQUE, dueAt INTEGER NOT NULL, claimedAt INTEGER NOT NULL, attemptAt INTEGER,
 settledAt INTEGER, outcome TEXT NOT NULL, reason TEXT, messageId TEXT, count INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS fw_unfinished ON fw_batches(taskId,outcome);
`;
const schemaReady=db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fw_tasks'").get();
const changeFields='kind,title,link,decision,at';
function readChanges(db,row,where,params){
  const facts=row.factRecord!==undefined && row.conditionSpec && JSON.parse(row.conditionSpec).kind==='fact';
  return db.prepare('SELECT '+changeFields+(facts?',proof':'')+' FROM fw_entries '+where).all(...params).map(({proof,...item})=>proof?{...item,proof:JSON.parse(proof)}:item);
}
function compareFact(row,condition,result,now){
  const old=JSON.parse(row.factRecord||'{}'),f=result?.fact;
  if(result?.sourceUrl!==row.url || result.format!=='page' || result.condition?.kind!=='fact'||result.condition.text!==condition.text||
    result.condition.also!==condition.also || !Number.isFinite(result.fetchedAt)||result.fetchedAt<row.notBefore ||
    !/^[a-f0-9]{64}$/u.test(f?.signature??'') || !['baseline','same','silent','notify','conflict'].includes(f.decision) ||
    !Array.isArray(f.claims)||!f.claims.length||f.claims.length>8 || f.claims.some(c=>!c||![row.url,condition.also].includes(c.url)||!c.url||!clean(c.quote,160)||!c.quote||!clean(c.value,100)||!c.value||!c.quote.includes(c.value)))return {error:'invalid_feed'};
  if(f.decision==='conflict'){
    if(new Set(f.claims.map(c=>c.value)).size<2)return {error:'invalid_feed'};
    return {error:'fact_conflict',record:{...old,signature:f.signature,conflict:f.claims,conflictAt:now}};
  }
  const confirmed=f.confirmed;
  if(!confirmed || !f.claims.some(c=>c.url===confirmed.url && c.value===confirmed.value && c.quote===confirmed.quote))return {error:'invalid_feed'};
  const notify=row.baseline && old.confirmed && f.decision==='notify';
  const round=(old.round??0)+(notify?1:0);
  const record={proofVersion:FACT_PROOF_VERSION,signature:f.signature,confirmed,round,trigger:f.trigger,met:f.met};
  if(!notify)return {record,entries:[]};
  const proof={before:old.confirmed,after:confirmed};
  const entries=normalizeEntries([{id:'fact-change-'+round,title:condition.text+' · '+old.confirmed.value+' → '+confirmed.value,link:confirmed.url}],false);
  return {record,entries,proof};
}
function view(db,account,row,now) {
  if(!row)return null;
  const {checkToken,sourceId,claimedAt,dormant,baseline,conditionSpec,...task}=row;
  task.account=account;
  task.origin=sourceId.startsWith('planner:')?'planner':'conversation';
  if(task.factRecord!==undefined)task.factRecord=task.factRecord?JSON.parse(task.factRecord):null;
  task.condition=conditionSpec?JSON.parse(conditionSpec):null;
  task.sourceKind=task.condition?'page':canonicalBiliSpace(row.url)?'bili_uploads':'feed';
  task.schedule=row.schedule?JSON.parse(row.schedule):null;
  task.checkSchedule=row.checkSchedule?JSON.parse(row.checkSchedule):null;
  if(task.endAt!==null && task.endAt<=now && ['active','paused'].includes(task.status)){
    task.status='ended';task.nextCheckAt=null;task.nextDigestAt=null;
  }
  task.changes=readChanges(db,row,'WHERE taskId=? AND kind IS NOT NULL ORDER BY seq DESC LIMIT 12',[row.id]);
  task.pendingReviewCount=db.prepare('SELECT COUNT(*) n FROM fw_review WHERE taskId=?').get(row.id).n;
  task.reviewTitles=db.prepare('SELECT title FROM fw_review WHERE taskId=? ORDER BY itemId LIMIT 5').all(row.id).map(r=>r.title);
  task.lastDelivery=db.prepare('SELECT outcome,dueAt,attemptAt,settledAt,reason,messageId,count FROM fw_batches WHERE taskId=? ORDER BY seq DESC LIMIT 1').get(row.id)??null;
  return task;
}
function spec(input,now) {
  if(!input || !Number.isInteger(input.intervalMinutes)||input.intervalMinutes<15||input.intervalMinutes>10080 ||
      !['changes','digest','query'].includes(input.mode)||!['all','stable'].includes(input.filter??'all'))return null;
  const schedule=input.mode==='digest' && normalizeReminderSchedule(input.schedule);
  const checkSchedule=input.checkSchedule==null?null:normalizeReminderSchedule(input.checkSchedule);
  if(input.checkSchedule!=null && !checkSchedule)return null;
  if(input.mode==='digest' && (!schedule || schedule.kind==='once') || input.mode!=='digest' && input.schedule!=null)return null;
  if(input.endAt!=null && (!Number.isSafeInteger(input.endAt)||input.endAt<=now||input.endAt>8.64e15))return null;
  if(!clean(input.titleContains??'',80) || !clean(input.wording??'',120))return null;
  let url;
  try{url=canonicalBiliSpace(input.url) || canonicalFeedUrl(input.url);}catch{return null;}
  if(!url)return null;
  const condition=input.condition??null;
  if(condition!==null && (!validPageCondition(condition)||canonicalBiliSpace(url)||input.filter==='stable'||input.titleContains))return null;
  if(condition?.also && (canonicalFeedUrl(condition.also)!==condition.also||condition.also===url||canonicalBiliSpace(condition.also)))return null;
  const conditionSpec=condition?JSON.stringify(condition.kind==='text'?{kind:'text',text:condition.text}:{kind:condition.kind,...(condition.text?{text:condition.text}:{}),...(condition.also?{also:condition.also}:{})}):null;
  return {url,conditionSpec,mode:input.mode,filter:input.filter??'all',titleContains:(input.titleContains??'').trim(),
    intervalMinutes:input.intervalMinutes,schedule:schedule||null,checkSchedule,endAt:input.endAt??null,wording:(input.wording??'').trim()};
}
function nextCheck(row,now,intervalMs) {
  return row.checkSchedule?reminderOccurrence(JSON.parse(row.checkSchedule),now):now+intervalMs;
}
// A one-time comparison may still owe its final notification or digest.
// Only close it after the outbox is empty, including the no-change case.
function finishLastCheck(db,id) {
  db.prepare(`UPDATE fw_tasks SET status='ended',nextDigestAt=NULL
    WHERE id=? AND status='active' AND checkSchedule IS NOT NULL AND nextCheckAt IS NULL
    AND NOT EXISTS(SELECT 1 FROM fw_entries WHERE taskId=? AND queued=1)`).run(id,id);
}
function stopQueue(db,id,now,reason) {
  db.prepare('UPDATE fw_entries SET queued=0 WHERE taskId=? AND queued=1').run(id);
  db.prepare("UPDATE fw_batches SET outcome='skipped',reason=?,settledAt=? WHERE taskId=? AND outcome='claimed'").run(reason,now,id);
}
function sweep(db,now) {
  // Outstanding platform calls are never re-leased. We cannot tell if QQ
  // received a call which was interrupted after beginSend().
  db.prepare("UPDATE fw_batches SET outcome='unknown',reason='no_receipt',settledAt=? WHERE outcome='sending' AND attemptAt<=?").run(now,now-UNKNOWN_AFTER);
  for(const {id} of db.prepare("SELECT id FROM fw_tasks WHERE status IN ('active','paused') AND endAt<=?").all(now)){
    stopQueue(db,id,now,'ended');
    db.prepare("UPDATE fw_tasks SET status='ended',revision=revision+1,checkToken=NULL,claimedAt=NULL,nextCheckAt=NULL,nextDigestAt=NULL WHERE id=?").run(id);
  }
}
// Use publisher categories only. A beta tag always wins over a contradictory
// release tag; unlabelled records stay available for inspection as pending.
function matchFilter(row,item) {
  if(row.titleContains && !item.title.toLocaleLowerCase().includes(row.titleContains.toLocaleLowerCase()))return 'excluded';
  if(row.filter==='all')return 'match';
  const tags=item.categories.map(s=>s.trim().toLowerCase());
  const preview=tags.some(t=>['prerelease','pre-release','preview','alpha','beta','rc','nightly','测试版','预览版','候选版'].includes(t));
  const stable=tags.some(t=>['stable','stable release','正式版','正式发布','ga','general availability'].includes(t));
  return preview&&stable?'pending':preview?'excluded':stable?'match':'pending';
}
function normalizeEntries(entries,uploads) {
  if(!Array.isArray(entries)||entries.length>512)return null;
  const result=new Map();
  for(const e of entries){
    if(!e || !clean(e.id,4096)||!e.id || !clean(e.title,512)||!e.title ||
      !clean(e.link??'',4096)||!Array.isArray(e.categories??[]) || (e.categories??[]).some(s=>!clean(s,256)))return null;
    const item={title:e.title,link:e.link??'',categories:e.categories??[]};
    if(uploads){
      if(!Number.isSafeInteger(e.publishedAt) || e.publishedAt<=0)return null;
      item.publishedAt=e.publishedAt;
    }
    if(item.link && publicFeedEntryLink(item.link)!==item.link)return null;
    // Hash the bounded fields again to give every adapter the same storage
    // representation, including optional full-content fingerprints.
    const version=e.fingerprint??JSON.stringify([item.title,item.link,e.summary??'',Array.from(new Set(item.categories)).sort()]);
    if(typeof version!=='string' || version.length>16384)return null;
    item.fingerprint=createHash('sha256').update(version).digest('hex');
    item.id=createHash('sha256').update(e.id).digest('hex');
    if(result.has(item.id) && result.get(item.id).fingerprint!==item.fingerprint)return null;
    result.set(item.id,item);
  }
  return [...result.values()];
}

export class FeedWatchStore {
  constructor(root,{now=Date.now}={}){this.db=new ReminderStore(root,{now});this.now=now;}
  read(account,fn,empty=null){
    return this.db.access(account,false,db=>schemaReady(db)?fn(db):empty,empty);
  }
  write(account,fn){return this.db.access(account,true,db=>{
    db.exec(schema);
    if(!db.prepare("SELECT 1 FROM pragma_table_info('fw_tasks') WHERE name='checkSchedule'").get())
      db.exec('ALTER TABLE fw_tasks ADD COLUMN checkSchedule TEXT');
    if(!db.prepare("SELECT 1 FROM pragma_table_info('fw_tasks') WHERE name='conditionSpec'").get())
      db.exec('ALTER TABLE fw_tasks ADD COLUMN conditionSpec TEXT; ALTER TABLE fw_tasks ADD COLUMN pageState TEXT; ALTER TABLE fw_tasks ADD COLUMN pageEvidence TEXT');
    if(!db.prepare("SELECT 1 FROM pragma_table_info('fw_tasks') WHERE name='sourceTitle'").get())
      db.exec('ALTER TABLE fw_tasks ADD COLUMN sourceTitle TEXT; ALTER TABLE fw_tasks ADD COLUMN sourceTopic TEXT');
    if(!db.prepare("SELECT 1 FROM pragma_table_info('fw_tasks') WHERE name='factRecord'").get())
      db.exec('ALTER TABLE fw_tasks ADD COLUMN factRecord TEXT; ALTER TABLE fw_entries ADD COLUMN proof TEXT');
    return fn(db);
  });}
  list(actor) {
    if(!actorOK(actor))return [];
    return this.read(actor.account,db=>db.prepare('SELECT * FROM fw_tasks WHERE owner=? AND scope=? ORDER BY createdAt DESC,id').all(actor.owner,actor.scope)
      .map(row=>view(db,actor.account,row,this.now())),[]);
  }
  listAdmin(account,owner) {
    if(!QQ.test(account)||!QQ.test(owner))return [];
    return this.read(account,db=>db.prepare('SELECT * FROM fw_tasks WHERE owner=? ORDER BY createdAt DESC,id').all(owner)
      .map(row=>view(db,account,row,this.now())),[]);
  }
  sourceChoice(actor) {
    if(!actorOK(actor))return null;
    return this.read(actor.account,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='fw_source_choices'").get())return null;
      const row=db.prepare('SELECT * FROM fw_source_choices WHERE owner=? AND scope=? AND expires>?').get(actor.owner,actor.scope,this.now());
      return row?{...row,proposal:JSON.parse(row.proposal)}:null;
    });
  }
  putSourceChoice(actor,request,proposal,finish=false) {
    if(!actorOK(actor))return false;
    const now=this.now();
    return this.write(actor.account,db=>{
      db.prepare('DELETE FROM fw_source_choices WHERE expires<=?').run(now);
      if(finish)return !!db.prepare('UPDATE fw_source_choices SET proposal=? WHERE owner=? AND scope=? AND sourceId=? AND selected IS NULL AND json_array_length(proposal,\'$.options\')=0')
        .run(JSON.stringify(proposal),actor.owner,actor.scope,request.messageId).changes;
      return !!db.prepare(`INSERT INTO fw_source_choices(owner,scope,sourceId,sourceSeq,expires,proposal) VALUES(?,?,?,?,?,?)
        ON CONFLICT(owner,scope) DO UPDATE SET sourceId=excluded.sourceId,sourceSeq=excluded.sourceSeq,expires=excluded.expires,proposal=excluded.proposal,selected=NULL,taskId=NULL
        WHERE excluded.sourceSeq>fw_source_choices.sourceSeq`).run(actor.owner,actor.scope,request.messageId,request.seq,now+15*MIN,JSON.stringify(proposal)).changes;
    });
  }
  dismissChoice(actor,sourceId) {
    if(!actorOK(actor))return false;
    return this.write(actor.account,db=>!!db.prepare('UPDATE fw_source_choices SET selected=-1 WHERE owner=? AND scope=? AND sourceId=? AND selected IS NULL AND expires>?')
      .run(actor.owner,actor.scope,sourceId,this.now()).changes);
  }
  create(actor,input,sourceId,choiceIndex=null) {
    if(!actorOK(actor))return {status:'invalid_actor'};
    const now=this.now(), s=spec(input,now);
    if(!s || canonicalBiliSpace(s.url) && s.filter==='stable' || !clean(sourceId,128)||!sourceId)return {status:'invalid_input'};
    try{return this.write(actor.account,db=>{
      let chosen;
      if(choiceIndex!==null){
        const choice=db.prepare('SELECT * FROM fw_source_choices WHERE owner=? AND scope=? AND sourceId=? AND expires>?').get(actor.owner,actor.scope,sourceId,now);
        if(!choice || JSON.parse(choice.proposal).options?.[choiceIndex]?.url!==s.url)return {status:'choice_expired'};
        chosen=JSON.parse(choice.proposal);
        if(choice.selected!==null){
          if(choice.selected!==choiceIndex)return {status:'choice_closed'};
          const saved=selectRow(db,choice.taskId);
          return saved?{status:'existing',task:view(db,actor.account,saved,now)}:{status:'choice_closed'};
        }
      }
      const receipt=(status,row)=>{
        if(chosen && !row.sourceTitle){
          const title=chosen.options[choiceIndex].title;
          db.prepare('UPDATE fw_tasks SET sourceTitle=?,sourceTopic=? WHERE id=?').run(title,chosen.topic,row.id);
          row={...row,sourceTitle:title,sourceTopic:chosen.topic};
        }
        if(choiceIndex!==null)db.prepare('UPDATE fw_source_choices SET selected=?,taskId=? WHERE owner=? AND scope=? AND sourceId=?').run(choiceIndex,row.id,actor.owner,actor.scope,sourceId);
        return {status,task:view(db,actor.account,row,now)};
      };
      const prior=db.prepare('SELECT * FROM fw_tasks WHERE owner=? AND scope=? AND sourceId=?').get(actor.owner,actor.scope,sourceId);
      if(prior)return receipt('existing',prior);
      if(s.checkSchedule && reminderOccurrence(s.checkSchedule,now)===null)return {status:'past_due'};
      sweep(db,now);
      if(s.conditionSpec){
        const same=db.prepare("SELECT * FROM fw_tasks WHERE owner=? AND scope=? AND status='active' AND url=? AND conditionSpec=? ORDER BY createdAt,id LIMIT 1").get(actor.owner,actor.scope,s.url,s.conditionSpec);
        if(same)return receipt('existing',same);
      }else if(canonicalBiliSpace(s.url)){
        // A second request in the same conversation should not announce one
        // upload twice. Different filters, recipients or schedules stay independent.
        const same=db.prepare(`SELECT * FROM fw_tasks WHERE owner=? AND scope=? AND status='active'
          AND url=? AND mode=? AND filter=? AND titleContains=? AND intervalMinutes=? AND endAt IS ? AND schedule IS ? AND checkSchedule IS ? AND conditionSpec IS ?
          ORDER BY createdAt,id LIMIT 1`).get(actor.owner,actor.scope,s.url,s.mode,s.filter,s.titleContains,s.intervalMinutes,
            s.endAt,s.schedule?JSON.stringify(s.schedule):null,s.checkSchedule?JSON.stringify(s.checkSchedule):null,s.conditionSpec);
        if(same)return receipt('existing',same);
      }
      const limits=db.prepare("SELECT COUNT(*) total,COUNT(CASE WHEN owner=? THEN 1 END) mine FROM fw_tasks WHERE status IN ('active','paused')").get(actor.owner);
      if(limits.total>=128 || limits.mine>=16)return {status:'limit'};
      const id='fw_'+nonce();
      db.prepare(`INSERT INTO fw_tasks(id,owner,scope,sourceId,createdAt,url,mode,filter,titleContains,schedule,checkSchedule,intervalMinutes,wording,endAt,nextCheckAt,nextDigestAt,notBefore,conditionSpec)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,actor.owner,actor.scope,sourceId,now,s.url,s.mode,s.filter,s.titleContains,
        s.schedule?JSON.stringify(s.schedule):null,s.checkSchedule?JSON.stringify(s.checkSchedule):null,s.intervalMinutes,s.wording,s.endAt,now,s.schedule?reminderOccurrence(s.schedule,now):null,now,s.conditionSpec);
      return receipt('saved',selectRow(db,id));
    });}catch{return {status:'storage_unavailable'};}
  }
  manage(actor,id,revision,action,patch={}) {
    if(!actorOK(actor)||!ID.test(id)||!Number.isSafeInteger(revision)||!['reschedule','pause','resume','cancel'].includes(action))return {status:'invalid_input'};
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>action!=='reschedule'||!['mode','filter','titleContains','intervalMinutes','schedule','checkSchedule','endAt'].includes(k)))return {status:'invalid_input'};
    const now=this.now();
    try{return this.write(actor.account,db=>{
      sweep(db,now);
      const row=selectRow(db,id);
      if(!row||row.owner!==actor.owner||row.scope!==actor.scope)return {status:'not_found'};
      if(patch.filter==='stable' && canonicalBiliSpace(row.url))return {status:'invalid_input'};
      if(row.revision!==revision)return {status:'stale_revision'};
      if(!['active','paused'].includes(row.status)||action==='resume' && row.status!=='paused'||action==='pause' && row.status!=='active')return {status:'invalid_state'};
      const merged={...row,condition:row.conditionSpec?JSON.parse(row.conditionSpec):null,schedule:row.schedule?JSON.parse(row.schedule):null,checkSchedule:row.checkSchedule?JSON.parse(row.checkSchedule):null,...patch};
      if(merged.mode!=='digest' && patch.schedule===undefined)merged.schedule=null;
      const s=spec(merged,now);
      if(!s)return {status:'invalid_input'};
      const status={pause:'paused',cancel:'cancelled',resume:'active'}[action]??row.status;
      const rebase=row.filter!==s.filter || row.titleContains!==s.titleContains || action==='resume';
      const clock=s.checkSchedule?JSON.stringify(s.checkSchedule):null;
      const clockChanged=clock!==(row.checkSchedule??null);
      if ((clockChanged||action==='resume') && s.checkSchedule && reminderOccurrence(s.checkSchedule,now)===null)return {status:'past_due'};
      if(action==='reschedule' && !rebase && status==='active' && s.mode!=='query'){
        // Keep unreported changes when only the interval/digest calendar changes;
        // the old revision must lose its reservation before the new one can send.
        db.prepare("UPDATE fw_entries SET batch=NULL WHERE queued=1 AND batch IN(SELECT seq FROM fw_batches WHERE taskId=? AND outcome='claimed')").run(id);
        db.prepare("UPDATE fw_batches SET outcome='skipped',reason='edited',settledAt=? WHERE taskId=? AND outcome='claimed'").run(now,id);
      }else stopQueue(db,id,now,'edited');
      let next=null;
      if(status==='active'){
        if(rebase || !row.baseline)next=now;
        else if(clockChanged)next=s.checkSchedule?reminderOccurrence(s.checkSchedule,now):now+s.intervalMinutes*MIN;
        else next=clock?row.nextCheckAt:Math.min(row.nextCheckAt??now,now+s.intervalMinutes*MIN);
      }
      db.prepare(`UPDATE fw_tasks SET status=?,revision=revision+1,mode=?,filter=?,titleContains=?,intervalMinutes=?,schedule=?,checkSchedule=?,endAt=?,
        baseline=?,notBefore=?,checkToken=NULL,claimedAt=NULL,dormant=0,nextCheckAt=?,nextDigestAt=? WHERE id=?`).run(status,s.mode,s.filter,s.titleContains,s.intervalMinutes,
        s.schedule?JSON.stringify(s.schedule):null,clock,s.endAt,rebase?0:row.baseline,rebase?now:row.notBefore,next,status==='active'&&s.schedule?reminderOccurrence(s.schedule,now):null,id);
      if(status==='active')finishLastCheck(db,id);
      return {status:'saved',task:view(db,actor.account,selectRow(db,id),now)};
    });}catch{return {status:'storage_unavailable'};}
  }
  suspend(account) {
    if(!this.read(account,db=>db.prepare("SELECT 1 FROM fw_tasks WHERE status='active' AND dormant=0 LIMIT 1").get()))return;
    this.write(account,db=>{
      const now=this.now();sweep(db,now);
      for(const {id} of db.prepare("SELECT id FROM fw_tasks WHERE status='active' AND dormant=0").all()){
        stopQueue(db,id,now,'disabled');
        db.prepare('UPDATE fw_tasks SET dormant=1,baseline=0,nextCheckAt=?,nextDigestAt=NULL,checkToken=NULL,claimedAt=NULL WHERE id=?').run(now,id);
      }
    });
  }
  nextWakeAt(account) {
    return this.read(account,db=>db.prepare(`SELECT MIN(wake) wake FROM (
      SELECT CASE WHEN checkToken IS NULL THEN nextCheckAt ELSE claimedAt+? END wake FROM fw_tasks WHERE status='active'
      UNION ALL SELECT endAt FROM fw_tasks WHERE status IN ('active','paused')
      UNION ALL SELECT CASE WHEN outcome='sending' THEN attemptAt+? ELSE claimedAt+? END FROM fw_batches WHERE outcome IN ('claimed','sending')
      UNION ALL SELECT nextDigestAt FROM fw_tasks t WHERE status='active' AND mode='digest' AND NOT EXISTS(
        SELECT 1 FROM fw_batches b WHERE b.taskId=t.id AND b.outcome='claimed')
      UNION ALL SELECT e.at FROM fw_entries e JOIN fw_tasks t ON t.id=e.taskId WHERE e.queued=1 AND e.batch IS NULL AND t.status='active' AND t.mode='changes'
    )`).get(LEASE,UNKNOWN_AFTER,LEASE).wake);
  }
  // Give old, blocked public upload checks one chance on the corrected route.
  // Preserve the baseline, owner, schedule and revision. The normal worker still
  // owns policy checks, leases, deduplication and delivery to the original chat.
  recoverBlockedUploads(account) {
    const now=this.now();
    const eligible=db=>db.prepare(`SELECT id,url FROM fw_tasks WHERE status='active'
      AND lastError='proxy_route' AND checkToken IS NULL AND dormant=0
      AND nextCheckAt>? AND (endAt IS NULL OR endAt>?)`).all(now,now)
      .filter(row=>canonicalBiliSpace(row.url)===row.url);
    if(!this.read(account,db=>eligible(db).length,0))return;
    this.write(account,db=>{
      const due=db.prepare('UPDATE fw_tasks SET nextCheckAt=? WHERE id=?');
      for(const row of eligible(db))due.run(now,row.id);
    });
  }
  claimCheck(account) {
    const now=this.now();
    if((this.nextWakeAt(account)??Infinity)>now)return null;
    return this.write(account,db=>{
      sweep(db,now);
      const row=db.prepare("SELECT * FROM fw_tasks WHERE status='active' AND nextCheckAt<=? AND (checkToken IS NULL OR claimedAt<=?) ORDER BY nextCheckAt,id LIMIT 1").get(now,now-LEASE);
      if(!row)return null;
      const token=nonce(), start=row.dormant||(!row.baseline&&['permission','access_revoked'].includes(row.lastError))?now:row.notBefore;
      db.prepare(`UPDATE fw_tasks SET checkToken=?,claimedAt=?,notBefore=?,dormant=0,
        nextDigestAt=COALESCE(nextDigestAt,?) WHERE id=?`).run(token,now,start,row.schedule?reminderOccurrence(JSON.parse(row.schedule),now):null,row.id);
      const task=view(db,account,selectRow(db,row.id),now);
      const slot=task.checkSchedule && row.baseline?reminderOccurrence(task.checkSchedule,now,-1):null;
      return {account,id:row.id,revision:row.revision,token,task,readAfter:Math.max(task.notBefore,slot??0)};
    });
  }
  checkCurrent(c) {
    if(!c||!ID.test(c.id))return false;
    const now=this.now();
    return !!this.read(c.account,db=>db.prepare("SELECT 1 FROM fw_tasks WHERE id=? AND revision=? AND status='active' AND checkToken=? AND claimedAt>? AND (endAt IS NULL OR endAt>?)").get(c.id,c.revision,c.token,now-LEASE,now));
  }
  releaseCheck(c) {
    return this.write(c.account,db=>!!db.prepare("UPDATE fw_tasks SET checkToken=NULL,claimedAt=NULL WHERE id=? AND revision=? AND checkToken=?").run(c.id,c.revision,c.token).changes);
  }
  completeCheck(c,result) {
    if(!c||!ID.test(c.id))return false;
    const now=this.now();
    return this.write(c.account,db=>{
      sweep(db,now);
      const row=selectRow(db,c.id);
      if(!row||row.status!=='active'||row.revision!==c.revision||row.checkToken!==c.token||row.claimedAt<=now-LEASE)return false;
      let error=result?.error;
      const space=canonicalBiliSpace(row.url);
      if(result?.sourceUrl!=null && result.sourceUrl!==(space || row.url))error='source_conflict';
      if(!error && space && (result?.format!=='bili_uploads' || result.sourceUrl!==space ||
          !Number.isSafeInteger(result.fetchedAt) || result.fetchedAt<row.notBefore))error='invalid_feed';
      if(result?.cached && (!Number.isFinite(result.fetchedAt) || result.fetchedAt<Math.max(row.notBefore,c.readAfter??0)))error='stale_cache';
      let entries,fact;
      const condition=row.conditionSpec && JSON.parse(row.conditionSpec), observed=result?.observation;
      if(!error && condition?.kind==='fact'){
        fact=compareFact(row,condition,result,now);
        error=fact.error;entries=fact.entries;
      }else if(!error && condition){
        if(result?.sourceUrl!==row.url || result?.format!=='page' || condition.kind!==result.condition?.kind ||
           condition.text!==result.condition?.text || !Number.isFinite(result.fetchedAt) || result.fetchedAt<row.notBefore ||
           !(condition.kind==='updates'?observed?.state==='reading':['waiting','met'].includes(observed?.state)) || !clean(observed?.evidence,180)||!observed.evidence)error='invalid_feed';
        else if(condition.kind==='updates'){
          entries=normalizeEntries(observed.entries,false);
          if(!entries)error='invalid_feed';
        }else{
          // One stable occurrence per commission, independent of wording, URL
          // decorations or a later oscillation of the website's status.
          const transition=row.baseline && row.pageState==='waiting' && observed.state==='met';
          const recorded=db.prepare("SELECT 1 FROM fw_entries WHERE taskId=? LIMIT 1").get(row.id);
          entries=normalizeEntries(transition&&!recorded?[{id:'condition-met',fingerprint:'met',title:pageConditionLabel(condition)+' · '+observed.evidence,link:row.url}]:[],false);
        }
      }
      if(!error){
        try{entries??=normalizeEntries(result?.entries,space);}catch{/* Invalid source metadata is a failed check. */}
        if(!entries)error='invalid_feed';
      }
      const insert=[], heads=[], review=[];
      if(!error){
        const exact=db.prepare('SELECT 1 FROM fw_entries WHERE taskId=? AND itemId=? AND fingerprint=?');
        const head=db.prepare('SELECT fingerprint FROM fw_heads WHERE taskId=? AND itemId=?');
        for(const item of entries){
          const previous=head.get(row.id,item.id);
          if(previous?.fingerprint===item.fingerprint)continue;
          if(exact.get(row.id,item.id,item.fingerprint)){
            // A previously observed variant may be a stale replay or a deliberate
            // rollback. With no ordering evidence, keep it visible for review.
            if(row.baseline)review.push(item);
            else heads.push(item);
            continue;
          }
          // Removing a recent upload can bring an older video into the visible list.
          // Keep its identity for future comparisons without announcing it as new.
          const historical=space && !previous && item.publishedAt<Math.floor(row.notBefore/1000)*1000;
          const kind=row.baseline && !historical?(previous?'revised':'added'):null;
          insert.push({...item,kind,decision:matchFilter(row,item)});
          heads.push(item);
        }
        if(insert.length && db.prepare('SELECT COUNT(*) n FROM fw_entries WHERE taskId=?').get(row.id).n+insert.length>32768)error='history_limit';
      }
      if(error){
        // Only a fixed short adapter code may enter the user's record.
        const known=['fact_no_evidence','fact_model_unavailable','fact_conflict','permission','invalid_source','proxy_route','platform_restricted','access_revoked','budget','network','http','unreadable','too_large','source_conflict','invalid_feed','stale_cache','history_limit','unavailable'];
        const code=known.includes(error)||condition && (/^http_[45]\d\d$/u.test(error)||['condition_unknown','condition_conflict'].includes(error))?error:'check_failed';
        const failures=Math.min(10,row.failures+1);
        const wait=Math.max(row.intervalMinutes*MIN,Math.min(DAY,row.intervalMinutes*MIN*(2**(failures-1))));
        const planned=nextCheck(row,now,wait);
        // A missed daily check shouldn't cost another whole day. No catch-up on
        // one-off schedules, access problems or a site refusing the request.
        const retry=space && row.checkSchedule && planned!=null && failures<=2 &&
          ['network','http','stale_cache','unavailable'].includes(code);
        const next=retry?Math.min(planned,now+(failures===1?15:60)*MIN):planned;
        const revoked=['permission','access_revoked'].includes(code);
        if(code==='fact_conflict' && fact?.record)db.prepare('UPDATE fw_tasks SET factRecord=? WHERE id=?').run(JSON.stringify(fact.record),row.id);
        if(revoked)stopQueue(db,row.id,now,'permission');
        db.prepare(`UPDATE fw_tasks SET checkToken=NULL,claimedAt=NULL,checks=checks+1,lastCheckAt=?,lastResult='failed',lastError=?,
          nextCheckAt=?,failures=?,baseline=CASE WHEN ?=1 THEN 0 ELSE baseline END WHERE id=?`).run(now,code,next,failures,revoked?1:0,row.id);
        finishLastCheck(db,row.id);
        return true;
      }
      const save=db.prepare('INSERT INTO fw_entries(taskId,itemId,fingerprint,title,link,kind,decision,at,queued,proof) VALUES(?,?,?,?,?,?,?,?,?,?)');
      let added=0,revised=0;
      for(const e of insert){
        if(e.kind==='added')added++;if(e.kind==='revised')revised++;
        const notify=e.kind && (!space || e.kind==='added') && e.decision==='match' && row.mode!=='query';
        save.run(row.id,e.id,e.fingerprint,e.title,e.link,e.kind,e.decision,now,notify?1:0,fact?.proof?JSON.stringify(fact.proof):null);
      }
      const writeHead=db.prepare('INSERT INTO fw_heads VALUES(?,?,?) ON CONFLICT(taskId,itemId) DO UPDATE SET fingerprint=excluded.fingerprint');
      for(const e of heads)writeHead.run(row.id,e.id,e.fingerprint);
      db.prepare('DELETE FROM fw_review WHERE taskId=?').run(row.id);
      const saveReview=db.prepare('INSERT INTO fw_review VALUES(?,?,?)');
      for(const e of review)saveReview.run(row.id,e.id,e.title);
      const state=!row.baseline?'baseline':added&&revised?'mixed':added?'added':revised?'revised':review.length?'review':'unchanged';
      const notBefore=space && !row.baseline?result.fetchedAt:row.notBefore;
      if(fact)db.prepare('UPDATE fw_tasks SET factRecord=?,pageState=?,pageEvidence=? WHERE id=?').run(JSON.stringify(fact.record),'confirmed',fact.record.confirmed.quote,row.id);
      else if(condition)db.prepare('UPDATE fw_tasks SET pageState=?,pageEvidence=? WHERE id=?').run(observed.state,observed.evidence,row.id);
      db.prepare(`UPDATE fw_tasks SET checkToken=NULL,claimedAt=NULL,baseline=1,notBefore=?,checks=checks+1,failures=0,lastCheckAt=?,lastSuccessAt=?,lastError=NULL,lastResult=?,nextCheckAt=? WHERE id=?`)
        .run(notBefore,now,now,state,nextCheck(row,now,row.intervalMinutes*MIN),row.id);
      finishLastCheck(db,row.id);
      return true;
    });
  }
  claimDelivery(account) {
    const now=this.now();
    if((this.nextWakeAt(account)??Infinity)>now)return null;
    return this.write(account,db=>{
      sweep(db,now);
      // An expired reservation never crossed beginSend. Only these are safe
      // to return to the queue when a worker goes away.
      for(const b of db.prepare("SELECT seq FROM fw_batches WHERE outcome='claimed' AND claimedAt<=?").all(now-LEASE)){
        db.prepare('UPDATE fw_entries SET batch=NULL WHERE batch=? AND queued=1').run(b.seq);
        db.prepare('DELETE FROM fw_batches WHERE seq=?').run(b.seq);
      }
      const rows=db.prepare(`SELECT * FROM fw_tasks t WHERE status='active' AND dormant=0 AND mode<>'query'
        AND (mode='changes' OR nextDigestAt<=?) AND NOT EXISTS (
          SELECT 1 FROM fw_batches b WHERE b.taskId=t.id AND b.revision=t.revision AND b.outcome IN ('claimed','sending'))
        ORDER BY COALESCE(nextDigestAt,0),createdAt,id`).all(now);
      for(const row of rows) {
        const schedule=row.schedule && JSON.parse(row.schedule);
        const due=schedule?reminderOccurrence(schedule,now,-1):now;
        // A check scheduled for the digest minute may finish a few seconds later.
        // Wait for it so today's result can go into today's digest.
        const aligned=schedule && row.checkSchedule && reminderOccurrence(JSON.parse(row.checkSchedule),now,-1)===due;
        if(aligned && row.nextCheckAt!==null && row.nextCheckAt<=due)continue;
        const until=aligned?now:due;
        const count=db.prepare('SELECT COUNT(*) AS n,MIN(at) AS earliest FROM fw_entries WHERE taskId=? AND queued=1 AND batch IS NULL AND at<=?').get(row.id,until);
        if(!count.n){
          if(schedule)db.prepare('UPDATE fw_tasks SET nextDigestAt=? WHERE id=?').run(reminderOccurrence(schedule,now),row.id);
          continue;
        }
        const dueAt=schedule?due:count.earliest, token=nonce();
        const receipt=db.prepare("INSERT INTO fw_batches(taskId,revision,token,dueAt,claimedAt,outcome,count) VALUES(?,?,?,?,?,'claimed',?)")
          .run(row.id,row.revision,token,dueAt,now,count.n);
        db.prepare('UPDATE fw_entries SET batch=? WHERE taskId=? AND queued=1 AND batch IS NULL AND at<=?').run(receipt.lastInsertRowid,row.id,until);
        const changes=readChanges(db,row,'WHERE batch=? ORDER BY seq DESC LIMIT 8',[receipt.lastInsertRowid]);
        return {account,id:row.id,revision:row.revision,token,task:view(db,account,row,now),dueAt,changes,count:count.n};
      }
      return null;
    });
  }
  beginSend(c) {
    if(!c||!ID.test(c.id))return false;
    const now=this.now();
    return this.write(c.account,db=>{
      sweep(db,now);
      const row=selectRow(db,c.id);
      if(!row||row.status!=='active'||row.dormant||row.revision!==c.revision)return false;
      const b=db.prepare("SELECT seq FROM fw_batches WHERE taskId=? AND revision=? AND token=? AND outcome='claimed' AND claimedAt>?").get(c.id,c.revision,c.token,now-LEASE);
      if(!b)return false;
      db.prepare("UPDATE fw_batches SET outcome='sending',attemptAt=? WHERE seq=?").run(now,b.seq);
      db.prepare('UPDATE fw_entries SET queued=0 WHERE batch=?').run(b.seq);
      if(row.schedule)db.prepare('UPDATE fw_tasks SET nextDigestAt=? WHERE id=?').run(reminderOccurrence(JSON.parse(row.schedule),now),row.id);
      finishLastCheck(db,row.id);
      return true;
    });
  }
  releaseClaim(c) {
    if(!c||!ID.test(c.id))return false;
    return this.write(c.account,db=>{
      const b=db.prepare("SELECT seq FROM fw_batches WHERE taskId=? AND revision=? AND token=? AND outcome='claimed'").get(c.id,c.revision,c.token);
      if(!b)return false;
      db.prepare('UPDATE fw_entries SET batch=NULL WHERE batch=? AND queued=1').run(b.seq);
      db.prepare('DELETE FROM fw_batches WHERE seq=?').run(b.seq);
      return true;
    });
  }
  settle(c,outcome,messageId,reason) {
    if(!c||!ID.test(c.id)||!['confirmed','failed','unknown','skipped'].includes(outcome))return false;
    if(outcome==='confirmed' && !/^-?[1-9]\d{0,23}$/.test(String(messageId)))return false;
    const now=this.now();
    return this.write(c.account,db=>{
      const b=db.prepare('SELECT * FROM fw_batches WHERE taskId=? AND revision=? AND token=?').get(c.id,c.revision,c.token);
      if(!b||b.outcome!==(outcome==='skipped'?'claimed':'sending'))return false;
      const why=['permission','disabled','quiet','no_receipt'].includes(reason)?reason:null;
      db.prepare('UPDATE fw_batches SET outcome=?,reason=?,messageId=?,settledAt=? WHERE seq=?').run(outcome,why,outcome==='confirmed'?String(messageId):null,now,b.seq);
      db.prepare('UPDATE fw_entries SET queued=0 WHERE batch=?').run(b.seq);
      if(outcome==='skipped'){
        const row=selectRow(db,c.id);
        if(row.status==='active'&&row.revision===c.revision) {
          if(row.schedule)db.prepare('UPDATE fw_tasks SET nextDigestAt=? WHERE id=?').run(reminderOccurrence(JSON.parse(row.schedule),now),row.id);
          if(why==='permission'||why==='disabled'){
            stopQueue(db,c.id,now,why);
            db.prepare('UPDATE fw_tasks SET baseline=0,checkToken=NULL,claimedAt=NULL,notBefore=?,dormant=1 WHERE id=?').run(now,c.id);
          }
        }
      }
      finishLastCheck(db,c.id);
      return true;
    });
  }
}
