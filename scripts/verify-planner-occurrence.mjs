// Offline walkthrough. Each clock tick starts a new process against the same temporary database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ReminderStore} from '../packages/dsh-social-runtime/reminder-store.mjs';
import {ReminderDelivery} from '../packages/dsh-social-runtime/reminder-delivery.mjs';
import {reminderWeek} from '../packages/dsh-social-runtime/reminder-schedule.mjs';

const account='810001',owner='810002',scope='private:'+owner,actor={owner,account,scope};
const time=s=>Date.parse('2026-12-'+s+':00+08:00'),zone='Asia/Hong_Kong';
const friday=time('04T11:00'),sun=time('06T16:00'),mon=time('07T16:00'),nextSun=time('13T16:00');
const script=fileURLToPath(import.meta.url);
async function tick(root,at){
  const journal=path.join(root,'transport.jsonl'),now=()=>at;
  const calls=fs.existsSync(journal)?fs.readFileSync(journal,'utf8').trim().split('\n').filter(Boolean).length:0;
  const conn={connected:true,selfId:account,snapshot:()=>({identity:'verified'}),async call(name,args){
    assert.equal(name,'send_msg');assert.equal(String(args.user_id),owner);
    const messageId=9001+calls;
    fs.appendFileSync(journal,JSON.stringify({at,text:args.message[0].data.text,messageId})+'\n');return {message_id:messageId};
  }};
  const reminders=new ReminderStore(root,{now});
  const rt={reminders,cfg:{root,adminRoot:root,botQQ:account,controls:{remindersEnabled:true,quietHours:'00:00-00:00'}},
    bridge:{opts:{config:{enabled:true,dmPolicy:'open',allowFrom:[],sendIntervalMs:300},conn},mutedUntil:new Map()},store:{sent(){}}};
  await new ReminderDelivery(rt,{now}).tick();
}
if(process.argv[2]==='--tick'){
  const root=fs.realpathSync(process.argv[3]);
  assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(root),/^galatea-week-[\w-]+$/u);
  await tick(root,Number(process.argv[4]));
}else{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'galatea-week-'));
  try{
    let clock=friday;
    const store=new ReminderStore(root,{now:()=>clock});
    const {task}=store.create(actor,{text:'喝下午茶',deliveryMode:'required',
      schedule:{kind:'weekly',weekday:7,time:'16:00',timeZone:zone}},'synthetic-delegation');
    const move={originalAt:sun,expectedAt:sun,at:mon};
    const change=patch=>store.changeOccurrence(actor,task.id,task.revision,patch);
    assert.equal(change(move).task.nextAt,mon);
    assert.equal(change(move).task.edits.length,1);
    assert.equal(change({...move,expectedAt:mon,at:nextSun}).status,'occupied_slot');
    assert.equal(change({...move,at:mon+3600000}).status,'stale_revision');
    assert.equal(store.changeOccurrence({...actor,scope:'group:810004'},task.id,1,move).status,'not_found');
    const row=()=>store.list(actor)[0];
    const start=time('07T00:00'),week=()=>reminderWeek(row(),start,start+7*86400000,clock);
    assert.deepEqual(week().map(e=>e.at),[mon,nextSun]);
    const ticks=[];
    const receipts=()=>fs.existsSync(path.join(root,'transport.jsonl'))?fs.readFileSync(path.join(root,'transport.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s)):[];
    function restart(at,label,expected){
      clock=at;
      const run=spawnSync(process.execPath,[script,'--tick',root,String(at)],{encoding:'utf8',windowsHide:true});
      assert.equal(run.status,0,run.stderr);assert.equal(receipts().length,expected,label);
      ticks.push({local:label,totalMessages:expected,nextAt:new Date(row().nextAt).toISOString()});
    }
    restart(sun,'12-06 周日 16:00',0);
    restart(mon,'12-07 周一 16:00',1);
    restart(mon,'周一同一分钟重启',1);
    assert.equal(row().last.outcome,'confirmed');assert.equal(row().last.messageId,'9001');
    assert.equal(week()[0].done,false);
    const status=done=>change({originalAt:sun,expectedAt:mon,done});
    assert.equal(status(true).task.edits[0].done,true);
    assert.deepEqual(week().map(e=>e.done),[true,false]);
    assert.equal(status(false).task.edits[0].done,false);
    restart(nextSun,'12-13 周日 16:00',2);
    restart(nextSun,'次周日同一分钟重启',2);
    console.log(JSON.stringify({source:'隔离私聊，每周日 16:00 喝下午茶，一定提醒',timeZone:zone,ticks,
      completion:'送达时待办；勾选仅周一办完；撤销后仍有原送达回执',transport:'本机模拟 QQ 接收端',messages:receipts()},null,2));
  }finally{
    assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(os.tmpdir()));
    fs.rmSync(root,{recursive:true,force:true});
  }
}
