import {randomBytes} from 'node:crypto';
import {existsSync,mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {safePath} from './store.mjs';
import {normalizeReminderSchedule,reminderOccurrence} from './reminder-schedule.mjs';
export {formatReminderTime} from './reminder-schedule.mjs';

const require=createRequire(import.meta.url);
const QQ=/^[1-9]\d{4,14}$/;
const ID=/^rm_[0-9a-f]{20}$/;
const MINUTE=60_000;
const LEASE=MINUTE;
const UNKNOWN_AFTER=5*MINUTE;
const modes=['required','casual','silent'];
const newId=()=>randomBytes(10).toString('hex');
const schema=`
CREATE TABLE IF NOT EXISTS tasks (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT NOT NULL, sourceId TEXT NOT NULL,
 revision INTEGER NOT NULL, status TEXT NOT NULL, text TEXT NOT NULL, wording TEXT NOT NULL,
 schedule TEXT NOT NULL, catchUpMinutes INTEGER NOT NULL, nextAt INTEGER, createdAt INTEGER NOT NULL,
 UNIQUE(owner,scope,sourceId)
);
CREATE INDEX IF NOT EXISTS schedule_due ON tasks(status,nextAt);
CREATE TABLE IF NOT EXISTS occurrences (
 id TEXT NOT NULL REFERENCES tasks(id), revision INTEGER NOT NULL, dueAt INTEGER NOT NULL,
 outcome TEXT NOT NULL, token TEXT NOT NULL, claimedAt INTEGER, attemptAt INTEGER,
 settledAt INTEGER, reason TEXT, messageId TEXT, PRIMARY KEY(id,revision,dueAt)
);
CREATE INDEX IF NOT EXISTS delivery_state ON occurrences(outcome,attemptAt);
CREATE TABLE IF NOT EXISTS handoff_outbox (
 run TEXT NOT NULL, input TEXT NOT NULL, task TEXT NOT NULL REFERENCES tasks(id), owner TEXT NOT NULL,
 payload TEXT NOT NULL, state TEXT NOT NULL, receipt TEXT, PRIMARY KEY(run,input)
);
`;

function actorOK(a) {
  return typeof a?.account==='string' && QQ.test(a.account) && typeof a.owner==='string' && QQ.test(a.owner) &&
    typeof a.scope==='string' && (a.scope==='private:'+a.owner || /^group:[1-9]\d{4,14}$/.test(a.scope));
}
function validText(s,max) { return typeof s==='string' && s.trim().length>0 && s.length<=max && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s); }
function validWindow(m) {return Number.isInteger(m) && m>=0 && m<=1440;}
function inWindow(row,dueAt,now) {
  return now>=dueAt && now-dueAt < Math.max(1,row.catchUpMinutes)*MINUTE;
}
function projection(db,account,row) {
  if (!row) return null;
  const last=db.prepare('SELECT revision,dueAt,claimedAt,attemptAt,settledAt,outcome,reason,messageId FROM occurrences WHERE id=? ORDER BY dueAt DESC,revision DESC LIMIT 1').get(row.id) ?? null;
  const recent=db.prepare("SELECT DISTINCT dueAt FROM occurrences WHERE id=? AND outcome NOT IN ('claimed','sending') AND COALESCE(reason,'')!='edited' ORDER BY dueAt DESC LIMIT 32").all(row.id);
  const {sourceId,occurrenceEdits,...rest}=row;
  return {...rest,edits:JSON.parse(occurrenceEdits??'[]'),recent,deliveryMode:row.deliveryMode??'required',account,origin:sourceId.startsWith('planner:')?'planner':'conversation',schedule:JSON.parse(row.schedule),last:last && {...last}};
}
function advance(db,row,dueAt,now) {
  const schedule=JSON.parse(row.schedule);
  const nextAt=reminderOccurrence(schedule,Math.max(now,dueAt),1,JSON.parse(row.occurrenceEdits??'[]'));
  db.prepare("UPDATE tasks SET nextAt=?,status=? WHERE id=? AND revision=? AND status='active' AND nextAt=?")
    .run(nextAt,nextAt===null?'completed':'active',row.id,row.revision,dueAt);
}
function prune(db,id) {
  db.prepare("DELETE FROM occurrences WHERE id=? AND outcome NOT IN ('claimed','sending') AND rowid NOT IN (SELECT rowid FROM occurrences WHERE id=? ORDER BY dueAt DESC,revision DESC LIMIT 32)").run(id,id);
}
function skipOccurrence(db,row,dueAt,now,reason) {
  db.prepare(`INSERT INTO occurrences(id,revision,dueAt,outcome,token,settledAt,reason) VALUES(?,?,?,'skipped','',?,?)
    ON CONFLICT(id,revision,dueAt) DO UPDATE SET outcome='skipped',settledAt=excluded.settledAt,reason=excluded.reason
    WHERE occurrences.outcome='claimed'`).run(row.id,row.revision,dueAt,now,reason);
}
function staleSends(db,now) {
  const stale=db.prepare("SELECT id,revision,dueAt FROM occurrences WHERE outcome='sending' AND attemptAt<=?").all(now-UNKNOWN_AFTER);
  for(const item of stale){
    db.prepare("UPDATE occurrences SET outcome='unknown',reason='no_receipt',settledAt=? WHERE id=? AND revision=? AND dueAt=?").run(now,item.id,item.revision,item.dueAt);
    const row=db.prepare('SELECT * FROM tasks WHERE id=?').get(item.id);
    if(row.revision===item.revision && row.nextAt===item.dueAt) advance(db,row,item.dueAt,now);
    prune(db,item.id);
  }
}
function readOnlyDue(db,now,discard) {
  const due=db.prepare(`SELECT 1 FROM tasks t WHERE status='active' AND nextAt<=?
    AND NOT EXISTS(SELECT 1 FROM occurrences o WHERE o.id=t.id AND o.revision=t.revision AND o.dueAt=t.nextAt
      AND (o.outcome='sending' OR (o.outcome='claimed' AND o.claimedAt>? AND ?=0))) LIMIT 1`).get(now,now-LEASE,discard?1:0);
  return Boolean(due ||
    db.prepare("SELECT 1 FROM occurrences WHERE outcome='sending' AND attemptAt<=? LIMIT 1").get(now-UNKNOWN_AFTER));
}

export class ReminderStore {
  constructor(root,{now=Date.now}={}) {this.root=root;this.now=now;}

  // Short transactions keep the console and QQ process on one authority, even
  // when an operator edits a reminder while the background worker is awake.
  access(account,write,fn,absent) {
    if(typeof account!=='string' || !QQ.test(account)) throw Error('invalid_actor');
    let db;
    try {
      const dir=safePath(this.root,'reminders'), file=safePath(dir,account+'.sqlite');
      if(!write && !existsSync(file))return absent;
      if(write)mkdirSync(dir,{recursive:true});
      for(const suffix of ['-journal','-wal','-shm']) safePath(dir,account+'.sqlite'+suffix);
      const {DatabaseSync}=require('node:sqlite');
      db=new DatabaseSync(file,{readOnly:!write});
      db.exec('PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON;');
      db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
      if(write){
        db.exec(schema);
        const columns=db.prepare('PRAGMA table_info(tasks)').all().map(c=>c.name);
        if(!columns.includes('occurrenceEdits'))db.exec("ALTER TABLE tasks ADD COLUMN occurrenceEdits TEXT NOT NULL DEFAULT '[]'");
        if(!columns.includes('ruleSince'))db.exec('ALTER TABLE tasks ADD COLUMN ruleSince INTEGER');
        if(!columns.includes('deliveryMode'))
          db.exec("ALTER TABLE tasks ADD COLUMN deliveryMode TEXT NOT NULL DEFAULT 'required'");
      }
      const result=fn(db);
      db.exec('COMMIT');
      return result;
    } catch { throw Error('storage_unavailable'); }
    finally { db?.close(); }
  }

  create(actor,input,sourceId) {
    if(!actorOK(actor))return {status:'invalid_actor'};
    if(!input || !validText(input.text,300) || (input.wording!=null && input.wording!=='' && !validText(input.wording,400)) ||
      !modes.includes(input.deliveryMode??'required') || !validText(sourceId,128) || !validWindow(input.catchUpMinutes??0))return {status:'invalid_input'};
    const schedule=normalizeReminderSchedule(input.schedule);
    if(!schedule)return {status:'invalid_schedule'};
    try{return this.access(actor.account,true,db=>{
      const project=row=>projection(db,actor.account,row);
      const existing=db.prepare('SELECT * FROM tasks WHERE owner=? AND scope=? AND sourceId=?').get(actor.owner,actor.scope,sourceId);
      if(existing)return {status:'existing',task:project(existing)};
      const now=this.now(),nextAt=reminderOccurrence(schedule,now);
      if(nextAt===null)return {status:'past_due'};
      const limits=db.prepare("SELECT COUNT(*) n,COUNT(CASE WHEN owner=? THEN 1 END) mine FROM tasks WHERE status IN ('active','paused')").get(actor.owner);
      if(limits.n>=1024 || limits.mine>=64)return {status:'limit'};
      const id='rm_'+newId();
      db.prepare("INSERT INTO tasks(id,owner,scope,sourceId,revision,status,text,wording,schedule,catchUpMinutes,nextAt,createdAt,deliveryMode) VALUES(?,?,?,?,1,'active',?,?,?,?,?,?,?)")
        .run(id,actor.owner,actor.scope,sourceId,input.text.trim(),input.wording?.trim()??'',JSON.stringify(schedule),input.catchUpMinutes??0,nextAt,now,input.deliveryMode??'required');
      return {status:'saved',task:project(db.prepare('SELECT * FROM tasks WHERE id=?').get(id))};
    });}catch{return {status:'storage_unavailable'};}
  }

  list(actor) {
    if(!actorOK(actor))return [];
    return this.access(actor.account,false,db=>db.prepare('SELECT * FROM tasks WHERE owner=? AND scope=? ORDER BY createdAt DESC,rowid DESC').all(actor.owner,actor.scope)
      .map(row=>projection(db,actor.account,row)),[]);
  }
  listAdmin(account,owner) {
    if(!QQ.test(account) || owner!==undefined && !QQ.test(owner))return [];
    return this.access(account,false,db=>{
      const rows=owner===undefined ? db.prepare('SELECT * FROM tasks ORDER BY createdAt DESC,rowid DESC').all() :
        db.prepare('SELECT * FROM tasks WHERE owner=? ORDER BY createdAt DESC,rowid DESC').all(owner);
      return rows.map(row=>projection(db,account,row));
    },[]);
  }
  changeOccurrence(actor,id,revision,{originalAt,expectedAt,at,done}) {
    const moving=at!==undefined;
    if(!actorOK(actor) || !ID.test(id) || !Number.isSafeInteger(revision) ||
       ![originalAt,expectedAt,...(moving?[at]:[])].every(t=>Number.isSafeInteger(t) && t>0 && t<253402300800000 && t%MINUTE===0) ||
       (moving?done!==undefined:typeof done!=='boolean'))return {status:'invalid_input'};
    return this.access(actor.account,true,db=>{
      const get=()=>db.prepare('SELECT * FROM tasks WHERE id=? AND owner=? AND scope=?').get(id,actor.owner,actor.scope);
      const row=get();
      if(!row)return {status:'not_found'};
      if(row.revision!==revision)return {status:'stale_revision'};
      const now=this.now(), rule=JSON.parse(row.schedule), edits=JSON.parse(row.occurrenceEdits);
      const edit=edits.find(e=>e.originalAt===originalAt), current=edit?.at??originalAt;
      const result=()=>({status:'saved',task:projection(db,actor.account,get())});
      const knownHistory=Boolean(db.prepare("SELECT 1 FROM occurrences WHERE id=? AND dueAt=? AND outcome NOT IN ('claimed','sending') AND COALESCE(reason,'')!='edited'").get(id,current));
      if(!edit && !knownHistory && (originalAt<(row.ruleSince??row.createdAt) || reminderOccurrence(rule,originalAt,-1)!==originalAt))return {status:'invalid_occurrence'};
      if(row.status==='cancelled' || (moving && (row.status!=='active' || rule.kind==='once' || edit?.archived)))return {status:'invalid_state'};
      if(moving && at===current || !moving && current===expectedAt && Boolean(edit?.done)===done)return result();
      if(expectedAt!==current)return {status:'stale_revision'};
      let next=row.nextAt;
      if(moving){
        if(current<=now || at<=now || knownHistory)return {status:'past_due'};
        if(reminderOccurrence(rule,at,-1,edits)===at)return {status:'occupied_slot'};
        if(db.prepare("SELECT 1 FROM occurrences WHERE id=? AND revision=? AND dueAt=? AND outcome='sending'").get(id,revision,current))return {status:'invalid_state'};
        db.prepare("DELETE FROM occurrences WHERE id=? AND revision=? AND dueAt=? AND outcome='claimed'").run(id,revision,current);
      }
      const item=edit??{originalAt,at:originalAt,done:false};
      if(!edit)edits.push(item);
      if(moving)item.at=at;else item.done=done;
      if(moving && next!==null){
        // Keep an overdue earlier slot for the worker's ordinary catch-up policy.
        next=reminderOccurrence(rule,Math.min(next-1,now),1,edits);
      }
      db.prepare('UPDATE tasks SET occurrenceEdits=?,nextAt=? WHERE id=?').run(JSON.stringify(edits.filter(e=>e.done || e.at!==e.originalAt)),next,id);
      return result();
    });
  }
  manage(actor,id,revision,action,patch={}) {
    if(!actorOK(actor))return {status:'invalid_actor'};
    return this.edit(actor.account,id,revision,action,patch,actor);
  }
  manageAdmin(account,id,revision,action,patch={}) {
    if(typeof account!=='string' || !QQ.test(account))return {status:'invalid_actor'};
    return this.edit(account,id,revision,action,patch);
  }
  edit(account,id,revision,action,patch,actor,handoff) {
    if(!ID.test(id) || !Number.isSafeInteger(revision) || revision<1 || !['set_mode','reschedule','pause','resume','cancel'].includes(action))return {status:'invalid_input'};
    const fields=action==='set_mode'?['deliveryMode']:action==='reschedule'?['schedule','catchUpMinutes']:[];
    if(!patch || typeof patch!=='object' || Array.isArray(patch) || Object.keys(patch).some(k=>!fields.includes(k)) ||
       action==='set_mode'&&!modes.includes(patch.deliveryMode)) return {status:'invalid_input'};
    const changed=action==='reschedule' && normalizeReminderSchedule(patch.schedule);
    if(action==='reschedule' && !changed)return {status:'invalid_schedule'};
    if(patch.catchUpMinutes!==undefined && !validWindow(patch.catchUpMinutes))return {status:'invalid_input'};
    try{return this.access(account,true,db=>{
      const get=()=>db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
      const row=get();
      if(!row || actor && (row.owner!==actor.owner || row.scope!==actor.scope))return {status:'not_found'};
      if(handoff && db.prepare('SELECT 1 FROM handoff_outbox WHERE run=? AND input=?').get(handoff.run,handoff.input))return {status:'existing'};
      if(row.revision!==revision)return {status:'stale_revision'};
      if(!['paused','active'].includes(row.status) || action==='pause' && row.status!=='active' || action==='resume' && row.status!=='paused')return {status:'invalid_state'};
      const now=this.now(), schedule=changed||JSON.parse(row.schedule);
      let nextAt=null, state=row.status;
      let edits=JSON.parse(row.occurrenceEdits), since=row.ruleSince;
      if(changed && JSON.stringify(changed)!==row.schedule){
        edits=edits.filter(e=>e.at<=now).map(e=>({...e,archived:true}));
        since=now;
      }
      if(action==='set_mode'){
        if(row.deliveryMode===patch.deliveryMode)return {status:'saved',task:projection(db,account,row)};
        nextAt=row.nextAt;
        if(nextAt!==null && db.prepare("SELECT 1 FROM occurrences WHERE id=? AND revision=? AND dueAt=? AND outcome='sending'").get(id,revision,nextAt)){
          nextAt=reminderOccurrence(schedule,Math.max(now,nextAt),1,edits);
          if(nextAt===null)state='completed';
        }
      }else if(action==='cancel') state='cancelled';
      else if(action==='pause') state='paused';
      else {
        if(action==='resume')state='active';
        const future=reminderOccurrence(schedule,now,1,edits);
        if(future===null)return {status:'past_due'};
        if(state==='active')nextAt=future;
      }
      db.prepare("UPDATE occurrences SET outcome='skipped',reason='edited',settledAt=? WHERE id=? AND revision=? AND outcome='claimed'").run(now,id,revision);
      db.prepare('UPDATE tasks SET revision=revision+1,status=?,nextAt=?,schedule=?,catchUpMinutes=?,deliveryMode=?,occurrenceEdits=?,ruleSince=? WHERE id=?')
        .run(state,nextAt,JSON.stringify(schedule),patch.catchUpMinutes??row.catchUpMinutes,patch.deliveryMode??row.deliveryMode,JSON.stringify(edits),since,id);
      if(handoff)db.prepare("INSERT INTO handoff_outbox(run,input,task,owner,payload,state) VALUES (?,?,?,?,?,'ready')")
        .run(handoff.run,handoff.input,id,row.owner,JSON.stringify(handoff.payload));
      return {status:'saved',task:projection(db,account,get())};
    });}catch{return {status:'storage_unavailable'};}
  }

  pendingHandoff(actor,run,task){
    if(!actorOK(actor))return [];
    return this.access(actor.account,false,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='handoff_outbox'").get())return [];
      return db.prepare("SELECT input,payload,state FROM handoff_outbox WHERE run=? AND task=? AND owner=? AND state IN ('ready','sending') ORDER BY rowid")
        .all(run,task,actor.owner).map(row=>({...row,payload:JSON.parse(row.payload)}));
    },[]);
  }
  advanceHandoff(actor,run,input,from,to,receipt=null){
    if(!actorOK(actor))return false;
    return this.access(actor.account,true,db=>db.prepare('UPDATE handoff_outbox SET state=?,receipt=?,payload=CASE WHEN ? IN (\'delivered\',\'cancelled\',\'unconfirmed\') THEN \'{}\' ELSE payload END WHERE run=? AND input=? AND owner=? AND state=?')
      .run(to,receipt,to,run,input,actor.owner,from).changes===1);
  }

  nextWakeAt(account) {
    return this.access(account,false,db=>db.prepare(`SELECT MIN(wake) AS wake FROM (
      SELECT CASE o.outcome WHEN 'claimed' THEN o.claimedAt+? WHEN 'sending' THEN o.attemptAt+? ELSE t.nextAt END AS wake
      FROM tasks t LEFT JOIN occurrences o ON o.id=t.id AND o.revision=t.revision AND o.dueAt=t.nextAt
      WHERE t.status='active' AND t.nextAt IS NOT NULL
      UNION ALL SELECT MIN(attemptAt)+? FROM occurrences WHERE outcome='sending'
    )`).get(LEASE,UNKNOWN_AFTER,UNKNOWN_AFTER).wake,null);
  }
  claimDue(account) {return this.due(account,null);}
  discardDue(account,reason='disabled') {
    if(reason!=='disabled')throw Error('invalid_input');
    this.due(account,reason);
  }
  due(account,discard) {
    const now=this.now();
    if(!this.access(account,false,db=>readOnlyDue(db,now,discard),false))return null;
    return this.access(account,true,db=>{
      staleSends(db,now);
      const rows=db.prepare("SELECT * FROM tasks WHERE status='active' AND nextAt<=? ORDER BY nextAt,id").all(now);
      for(const row of rows){
        const prior=db.prepare('SELECT outcome,claimedAt FROM occurrences WHERE id=? AND revision=? AND dueAt=?').get(row.id,row.revision,row.nextAt);
        if(prior?.outcome==='sending' || !discard && prior?.outcome==='claimed' && prior.claimedAt+LEASE>now)continue;
        const latest=reminderOccurrence(JSON.parse(row.schedule),now,-1,JSON.parse(row.occurrenceEdits));
        if(latest===null || latest<row.nextAt)continue;
        if(latest!==row.nextAt){
          skipOccurrence(db,row,row.nextAt,now,'coalesced');
          db.prepare('UPDATE tasks SET nextAt=? WHERE id=?').run(latest,row.id);
          row.nextAt=latest;
        }
        if(discard || !inWindow(row,latest,now)){
          skipOccurrence(db,row,latest,now,discard??'expired'); advance(db,row,latest,now); prune(db,row.id);
          continue;
        }
        const token=newId();
        const inserted=db.prepare(`INSERT INTO occurrences(id,revision,dueAt,outcome,token,claimedAt) VALUES(?,?,?,'claimed',?,?)
          ON CONFLICT(id,revision,dueAt) DO UPDATE SET token=excluded.token,claimedAt=excluded.claimedAt WHERE occurrences.outcome='claimed'`)
          .run(row.id,row.revision,latest,token,now);
        if(inserted.changes)return {account,id:row.id,revision:row.revision,dueAt:latest,token,task:projection(db,account,row)};
      }
      return null;
    });
  }
  beginSend(claim) {
    if(!claim || !ID.test(claim.id))return false;
    const {account,id,revision,dueAt,token}=claim;
    return this.access(account,true,db=>{
      const now=this.now(), row=db.prepare("SELECT * FROM tasks WHERE id=? AND revision=? AND status='active' AND nextAt=?").get(id,revision,dueAt);
      if(!row || !inWindow(row,dueAt,now))return false;
      return Boolean(db.prepare("UPDATE occurrences SET outcome='sending',attemptAt=? WHERE id=? AND revision=? AND dueAt=? AND token=? AND outcome='claimed' AND claimedAt>?")
        .run(now,id,revision,dueAt,token,now-LEASE).changes);
    });
  }
  releaseClaim(claim) {
    if(!claim || !ID.test(claim.id))return false;
    const {account,id,revision,dueAt,token}=claim;
    return this.access(account,true,db=>Boolean(db.prepare(
      "DELETE FROM occurrences WHERE id=? AND revision=? AND dueAt=? AND token=? AND outcome='claimed'")
      .run(id,revision,dueAt,token).changes));
  }
  settle(claim,outcome,messageId,reason) {
    if(!claim || !ID.test(claim.id) || !['confirmed','unknown','failed','skipped','offered'].includes(outcome))return false;
    if(messageId!==null && messageId!==undefined && !/^-?\d{1,24}$/.test(String(messageId)))return false;
    if(outcome==='confirmed' && (messageId===null || messageId===undefined || Number(messageId)===0))return false;
    const why=typeof reason==='string' && /^[a-z_]{1,40}$/.test(reason)?reason:null;
    const {account,id,revision,dueAt,token}=claim;
    return this.access(account,true,db=>{
      const now=this.now();
      // Once the send boundary is crossed, cancellation/reschedule cannot undo
      // an in-flight platform request; its receipt still belongs to the old revision.
      const expected=['skipped','offered'].includes(outcome)?'claimed':'sending';
      const updated=db.prepare("UPDATE occurrences SET outcome=?,messageId=?,reason=?,settledAt=? WHERE id=? AND revision=? AND dueAt=? AND token=? AND outcome=?")
        .run(outcome,messageId==null?null:String(messageId),why,now,id,revision,dueAt,token,expected);
      if(!updated.changes)return false;
      const row=db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
      if(row.revision===revision && row.nextAt===dueAt) advance(db,row,dueAt,now);
      prune(db,id);
      return true;
    });
  }
}
