import fs from 'node:fs';
import {createRequire} from 'node:module';
import {safePath} from './store.mjs';

const require=createRequire(import.meta.url);
const qq=/^[1-9]\d{4,14}$/;
const day=86400000;

function command(text){
  const s=text.trim().replace(/[。！!？?]+$/u,'').trim();
  if(/^(?:确认|同意)小号关联$/u.test(s))return {kind:'confirm'};
  if(/^(?:查看|查询)?小号关联(?:状态)?$/u.test(s)||/^(?:你知道我是主号的小号吗|我是主人的小号|我是主号的小号|我的小号关联好了吗|我有哪些小号|你知道我的小号是谁吗)$/u.test(s))return {kind:'status'};
  const remove=/^(?:取消|解除|拒绝)小号关联(?:\s+([1-9]\d{4,14}))?$/u.exec(s);
  if(remove)return {kind:'remove',target:remove[1]};
  const explicit=/^关联小号\s*([1-9]\d{4,14})$/u.exec(s);
  if(explicit)return {kind:'declare',target:explicit[1]};
  if(!/[不没别假若]|如果|听说|转述|转发|他说|她说|可能|也许|据说|[?？“”「」]/u.test(text)){
    const numbered=/^(?:我的小号(?:是|叫)?\s*(?:QQ(?:号)?\s*)?([1-9]\d{4,14})|(?:QQ(?:号)?\s*)?([1-9]\d{4,14})\s*是我(?:的)?小号|(?:[\p{L}\p{N} ·_-]{1,32}\s*是我(?:的)?小号|我的小号(?:是|叫)[\p{L}\p{N} ·_-]{1,32})[，,]\s*QQ(?:号)?\s*(?:是|为|[：:])?\s*([1-9]\d{4,14}))$/iu.exec(s);
    if(numbered)return {kind:'declare',target:numbered.slice(1).find(Boolean)};
    if(/^[\p{L}\p{N} ·_-]{1,32}是我(?:的)?小号$/u.test(s))return {kind:'need-number'};
  }
}

function fileFor(rt){
  const {ownerQQ,botQQ}=rt.identity??{};
  if(!qq.test(ownerQQ)||!qq.test(botQQ)||ownerQQ===botQQ)return;
  const name='account-links-'+botQQ+'-'+ownerQQ+'.sqlite';
  for(const suffix of ['-journal','-wal','-shm'])safePath(rt.store.root,name+suffix);
  return safePath(rt.store.root,name);
}
function database(file,write){
  const db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:!write});
  try{
    db.exec('PRAGMA busy_timeout=3000');
    if(write)db.exec(`CREATE TABLE IF NOT EXISTS links (peer TEXT PRIMARY KEY, declared INTEGER NOT NULL, confirmed INTEGER);
      CREATE TABLE IF NOT EXISTS applied (actor TEXT, message TEXT, PRIMARY KEY(actor,message));`);
    return db;
  }catch(e){db.close();throw e;}
}
const confirmedHint='这位发言人已在这个 QQ 私聊确认自己也是主号的使用者。称呼可以认得对方；聊天记录、画像和权限仍按当前账号处理。';
export function linkedSpeaker(rt,key){
  const actor=key.startsWith('private:')?key.slice(8):'';
  if(!qq.test(actor)||actor===rt.identity?.ownerQQ)return;
  let db;
  try{
    const file=fileFor(rt);
    if(!file||!fs.existsSync(file))return;
    db=database(file,false);
    if(db.prepare('SELECT 1 FROM links WHERE peer=? AND confirmed IS NOT NULL').get(actor))return confirmedHint;
  }catch{/* No verified identity information is available. */}finally{db?.close();}
}

function handle(rt,op,actor,message,time,now){
  const owner=rt.identity.ownerQQ,main=actor===owner,peer=main?op.target:actor;
  const file=fileFor(rt);
  if(!file)return '需要先在控制台设置有效的主号和机器人 QQ 号。';
  if(op.kind==='declare'||op.kind==='need-number'){
    if(!main)return '请从主号私聊我，告诉我要关联的 QQ 号。';
    if(op.kind==='need-number')return '同名的人可能有好几个。请从这里发「关联小号 QQ号」，把 QQ号换成数字。';
    if(peer===owner||peer===rt.identity.botQQ)return '请填小号本身的 QQ 号。';
  }
  if(op.kind==='remove'&&main&&!peer)return '用「解除小号关联 QQ号」指定你要取消的那一条。';
  if(op.kind==='remove'&&!main&&op.target&&op.target!==actor)return '这里只能解除当前账号自己的关联。';
  if(op.kind==='confirm'&&main)return '要从被声明的小号私聊我，双方才能确认。';
  const empty='当前账号没有待确认或已确认的小号关联。';
  if(!fs.existsSync(file)&&op.kind!=='declare')return empty;
  const write=op.kind!=='status';
  const db=database(file,write);
  try{
    if(!write){
      if(main){
        const rows=db.prepare('SELECT peer,confirmed FROM links WHERE confirmed IS NOT NULL OR declared>? ORDER BY declared DESC').all(now-day);
        return rows.length?rows.map(r=>r.peer+' · '+(r.confirmed?'双方已确认':'等小号确认')).join('\n'):empty;
      }
      const row=db.prepare('SELECT confirmed FROM links WHERE peer=? AND (confirmed IS NOT NULL OR declared>?)').get(peer,now-day);
      return !row?empty:row.confirmed?'我记得了，这个号和主号是你在用。这里只用这个号的聊天记录和权限。':
        '主号声明了这个 QQ 是小号，还在等你同意。愿意让角色在私聊认出你，就发「确认小号关联」；也可以发「拒绝小号关联」。';
    }
    db.exec('BEGIN IMMEDIATE');
    if(db.prepare('SELECT 1 FROM applied WHERE actor=? AND message=?').get(actor,message))return null;
    const row=db.prepare('SELECT * FROM links WHERE peer=?').get(peer);
    let reply;
    if(op.kind==='declare'){
      if(row?.confirmed)reply='这个 QQ 已经由双方确认了。';
      else{
        if(!row||row.declared<=now-day)db.prepare('INSERT OR REPLACE INTO links VALUES (?,?,NULL)').run(peer,now);
        reply='我记下了 '+peer+'，还在等另一端确认。请在一天内换到那个号，私聊我发「确认小号关联」。';
      }
    }else if(op.kind==='confirm'){
      if(row?.confirmed)reply='我记得这个号，双方已经确认了。';
      else{
        if(!row||row.declared<=now-day||time+999<row.declared)return empty;
        db.prepare('UPDATE links SET confirmed=? WHERE peer=?').run(now,peer);
        reply='对上了，这个号和主号都是你在用。以后在这个私聊我会认得你，两个号的聊天记录和权限还是各管各的。';
      }
    }else{
      if(!row||time+999<row.declared)return empty;
      db.prepare('DELETE FROM links WHERE peer=?').run(peer);reply='这条小号关联已经解除了。';
    }
    db.prepare('INSERT INTO applied VALUES (?,?)').run(actor,message);
    db.exec('COMMIT');return reply;
  }finally{db.close();}
}

// Run only on admitted, firsthand private text, before it can be merged with
// another turn or handed to an external agent. Never interpret quoted material.
export function handleAccountLink(bridge,ref,msg){
  if(ref.kind!=='private'||!msg.message.length||!msg.message.every(p=>p.type==='text')||msg.sub_type==='group'||
    msg.private||msg.confidential||msg.hidden)return false;
  const op=command(msg.message.map(p=>p.data?.text??'').join(''));
  if(!op)return false;
  const rt=bridge.social,actor=String(msg.user_id),message=String(msg.message_id),time=Number(msg.time)*1000;
  if(bridge.opts.config.dryRun||ref.key!=='private:'+actor||String(msg.self_id)!==rt.identity?.botQQ||
    !/^-?\d{1,24}$/.test(message)||!Number.isFinite(time)||rt.withdrawnQQInput(ref.key,msg))return true;
  const now=Date.now();
  if(op.kind!=='status'&&(time<=now-day||time>now+60000))return true;
  let reply;
  try{reply=handle(rt,op,actor,message,time,now);}
  catch{reply='我现在读写不了本机的账号关联记录。稍后可以发「查看小号关联」核对。';}
  return reply?sendNotice(bridge,actor,reply):true;
}

async function sendNotice(bridge,actor,text){
  try{
    const sent=await bridge.opts.conn.call('send_msg',{message_type:'private',user_id:actor,message:[{type:'text',data:{text}}]});
    if(!/^-?\d{1,24}$/.test(String(sent?.message_id)))throw Error('unconfirmed');
  }catch{bridge.social.status?.({lastAccountLinkNotice:'账号关联的私聊回执未确认，可查询当前状态。'});}
}
