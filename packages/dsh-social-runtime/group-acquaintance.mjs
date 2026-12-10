import fs from 'node:fs';
import {directText,isForwarded} from './inbound-content.mjs';
import {readTopicSource,sourceReceipt} from './topic-sources.mjs';
import {unavailableQQSources} from './user-collections.mjs';

// Consult only this group's own journal. A profile or another person's mention
// cannot establish that a member spoke here, much less that the bot replied.
function recentJournal(store,key,visit){
  let remaining=4*1024*1024;
  const files=fs.readdirSync(store.file(key,'history')).filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort().reverse().slice(0,31);
  for(const name of files){
    if(!remaining)break;
    const fd=fs.openSync(store.file(key,'history',name),'r');
    try{
      const size=fs.fstatSync(fd).size,bytes=Math.min(size,remaining);
      const buffer=Buffer.alloc(bytes),n=fs.readSync(fd,buffer,0,bytes,size-bytes);
      remaining-=bytes;
      const lines=buffer.toString('utf8',0,n).split('\n');
      if(bytes<size)lines.shift();
      for(const line of lines){
        if(!line.trim())continue;
        let row;
        try{row=JSON.parse(line);}catch{continue;}
        if(row&&typeof row==='object')visit(row);
      }
    }finally{fs.closeSync(fd);}
  }
}

export function asksAcquaintance(query){
  return /(?:认识|见过|眼熟|聊过|说过话|打过交道|回过|记得.{0,8}(?:谁|这位|他|她|我吗))/u.test(query)
    && /[?？吗嘛么]|(?:有没有|是否|认不认识|见没见|聊没聊|记不记得)|(?:谁|哪位)/u.test(query);
}
export function groupAcquaintance(store,key,source,targets,{allowed,cutoff}){
  const query=directText(source);
  if(!key.startsWith('group:')||!source||!asksAcquaintance(query))return;
  const subjects=[...new Set(targets)].filter(q=>q!==store.botQQ).slice(0,3);
  if(!subjects.length){
    if(/(?:认识|见过|记得)我(?:吗|嘛|么|[？?])/.test(query))subjects.push(source.qq);
    else return {提示:'这句没有可核对的群成员身份。需要认人时，请对方 @ 本人或引用本群原话。'};
  }
  const incoming=[],outgoing=[];
  try{
    recentJournal(store,key,row=>{
      if(!Number.isSafeInteger(row.seq)||row.seq>=cutoff||row.channel!=='qq'||!row.messageId||
        row.private||row.confidential||row.hidden||row.raw?.private||row.raw?.confidential||row.raw?.hidden||isForwarded(row))return;
      if(row.direction==='in'&&subjects.includes(row.qq)&&String(row.raw?.user_id)===row.qq&&
        String(row.raw?.group_id)===key.slice(6)&&String(row.raw?.message_id)===String(row.messageId))incoming.push(row);
      if(row.direction==='out'&&row.qq===store.botQQ&&row.replyToMessageId)outgoing.push(row);
    });
  }catch{return {提示:'本群记录暂时无法读取，无法确认相识情况。'};}
  const ids=new Set(incoming.map(r=>String(r.messageId)));
  const replies=outgoing.filter(r=>ids.has(String(r.replyToMessageId)));
  const withdrawn=unavailableQQSources(store.root,store.botQQ,key,[...incoming,...replies]);
  const usable=r=>!withdrawn.has(String(r.messageId))&&allowed(r)&&!store.corrections?.history?.(key,r,subjects);
  const seen=incoming.filter(usable).sort((a,b)=>b.seq-a.seq);
  const sent=replies.filter(usable).sort((a,b)=>b.seq-a.seq);
  return subjects.map(qq=>{
    const rows=seen.filter(r=>r.qq===qq);
    const byId=new Map(rows.map(r=>[String(r.messageId),r]));
    const reply=sent.find(r=>byId.get(String(r.replyToMessageId))?.seq<r.seq);
    const spoke=reply?byId.get(String(reply.replyToMessageId)):rows[0];
    return {qq,本群依据:reply?'有本人发言和角色回复该条的送达记录':spoke?
      '见过本人在本群发言，未核实直接对话':'当前可核对的本群记录中未找到本人发言，相识情况未知',
      ...(spoke?{本人发言:spoke.id}:{}),...(reply?{对应回复:reply.id}:{})};
  });
}

// Only answer a standalone check about one identified member. Mixed requests
// (e.g. "你认识他吗，帮我介绍一下") keep the normal conversational turn.
export function simpleAcquaintanceReply(store,key,source,evidence){
  if(!Array.isArray(evidence)||evidence.length!==1)return;
  const original=readTopicSource(store.root,key,sourceReceipt(key,source),{botQQ:store.botQQ,includeSpeech:true});
  if(!original?.speechSegments?.length||source.media||source.voice||source.richContent)return;
  const question=original.speechSegments.join('').trim();
  const clauses=question.split(/[，,。？！?!；;]+/u).map(s=>s.trim()).filter(Boolean);
  if(!clauses.length||!clauses.every(s=>/^(?:你们|你|之前|以前)?(?:俩|两个)?(?:之前|以前)?(?:在(?:这个|本)?群里?)?(?:直接)?(?:认不认识|认识|见过|聊过|说过话)(?:这位|这个人|他|她|我)?(?:了)?(?:吗|嘛|么|没|没有)?$/u.test(s)))return;
  const [record]=evidence;
  if(record.对应回复)return '聊过呀，群里有条消息是我直接回这位的。';
  if(record.本人发言)return '我在群里见过这位发消息。有没有直接聊过，我现在没找到能对上的回复。';
  return '这位以前有没有在群里说过话，我这边还没查到，认不认识也说不准。';
}
