import fs from 'node:fs';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {safePath} from './store.mjs';
import {ensureConnectionDirectory} from './onebot-private.mjs';

export const initialOrigin='https://ilinkai.weixin.qq.com';
export function tencentOrigin(value) {
  const u=new URL(value.startsWith('https://')?value:'https://'+value);
  if(u.username||u.password||u.port||u.protocol!=='https:'||!/^([a-z0-9-]+\.)*weixin\.qq\.com$/.test(u.hostname)) throw Error('ILINK_HOST');
  return u.origin;
}
export const wxFile=(admin,name)=>safePath(admin,'weixin-private',name);
export function readLocal(file){
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export function saveLocal(file,value){
  const tmp=file+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
  fs.renameSync(tmp,file);
}
export const scopeOf=b=>createHash('sha256').update(JSON.stringify(['weixin',b.bot,b.user])).digest('hex');
export function saveBinding(admin,b) {
  if(!['public','role'].includes(b.card)||typeof b.enabled!=='boolean'||![b.token,b.bot,b.user].every(x=>typeof x==='string'&&x.trim()&&x.length<=4096))throw Error('ILINK_BINDING');
  ensureConnectionDirectory(admin,'weixin-private');
  saveLocal(wxFile(admin,'binding.json'),{bot:b.bot,user:b.user,token:b.token,origin:tencentOrigin(b.origin),
    enabled:b.enabled,card:b.card,...(b.card==='role'&&typeof b.qq==='string'&&/^[1-9]\d{4,14}$/.test(b.qq)?{qq:b.qq}:{}),revision:randomUUID(),since:Date.now()});
}

// A pairing command is local proof, never ordinary chat or model input.
export const pairDigest=(revision,qq,phrase)=>createHash('sha256').update(JSON.stringify([revision,qq,phrase])).digest('hex');
export function captureWeixinProof(admin,ref,msg){
  const qq=String(msg?.user_id??'');
  if(!admin||ref?.key!=='private:'+qq||!Array.isArray(msg.message)||!msg.message.length||!msg.message.every(s=>s.type==='text'))return false;
  const phrase=msg.message.map(s=>s.data?.text).join('').trim();
  if(!/^确认共享微信记忆 [0-9]{8}$/.test(phrase))return false;
  try{
    const b=readLocal(wxFile(admin,'binding.json'));
    if(b&&!b.enabled){
      const file=wxFile(admin,'pair-proof.json'),proof=readLocal(file);
      if(proof&&proof.until>Date.now()&&proof.digest===pairDigest(b.revision,qq,phrase))
        saveLocal(file,{...proof,verified:true});
    }
  }catch{/* never route a failed pairing code to the model */}
  return true;
}

// The iLink protocol uses uint64 IDs. JSON.parse's source context retains the exact digits.
export function parsePacket(raw){
  return JSON.parse(raw,(key,value,ctx)=>key==='message_id'&&typeof value==='number'?ctx.source:value);
}
export async function ilink({origin=initialOrigin,token},endpoint,body,signal,timeout=15000){
  const headers={'iLink-App-Id':'bot','iLink-App-ClientVersion':String(0x02040a)};
  if(body!==undefined){
    headers['Content-Type']='application/json';
    headers.AuthorizationType='ilink_bot_token';
    headers['X-WECHAT-UIN']=Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64');
    if(token)headers.Authorization='Bearer '+token;
  }
  const timer=AbortSignal.timeout(timeout);
  const res=await fetch(tencentOrigin(origin)+'/ilink/bot/'+endpoint,{
    method:body===undefined?'GET':'POST',headers,redirect:'error',
    signal:signal?AbortSignal.any([signal,timer]):timer,
    body:body===undefined?undefined:JSON.stringify(token?{...body,base_info:{channel_version:'2.4.10',bot_agent:'Galatea/1.70.67'}}:body)
  });
  if(!res.ok)throw Error('ILINK_HTTP');
  const packet=parsePacket(await res.text());
  if(!packet||typeof packet!=='object'||Array.isArray(packet))throw Error('ILINK_PACKET');
  if(packet.ret||packet.errcode)throw Error([packet.ret,packet.errcode].includes(-14)?'ILINK_EXPIRED':'ILINK_REJECTED');
  return packet;
}
