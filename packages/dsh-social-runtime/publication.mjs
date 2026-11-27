export function suggestedKinds(text,{owner=false,lastKind}={}){
  text=String(text).trim();if(text.length>350||/怎么|如何|教程|插件|接口|配置|程序|引用|他说|她说|假设/.test(text))return[];
  const past=/(?:刚才|刚刚|已经|上次|之前|说过).{0,6}(?:发|改|换)|(?:发|改|换)(?:了|过).{0,8}(?:说说|签名|空间)/.test(text);
  const renewed=/(?:再|现在|请|要不|不如|建议).{0,8}(?:发|改|换)/.test(text);
  if(past&&!renewed)return[];
  if(/(?:不要|别|不用|先不|不准).{0,6}(?:发|改|更新)/.test(text))return[];
  const kinds=[];
  if(/(?:发|写|更新|来).{0,12}(?:说说|空间动态|条空间)|(?:空间|说说).{0,8}(?:发一|发个|更新)/.test(text))kinds.push('qzone');
  if(owner&&/(?:改|换|更新).{0,12}签名|签名.{0,8}(?:改|换|更新)/.test(text))kinds.push('signature');
  if(!kinds.length&&owner&&lastKind&&/^(?:发吧|发呀|发嘛|发一条吧|改吧|换吧)[。？?！!~～\s]*$/.test(text))kinds.push(lastKind);
  return kinds;
}
export function stripPublicationBlocks(raw){
  const blocks=[];let clean=String(raw).replace(/<social_publication\b[^>]*>([\s\S]*?)<\/social_publication\s*>/gi,(_,body)=>{blocks.push(body);return'';});
  clean=clean.replace(/<social_publication\b[\s\S]*$/gi,'').replace(/<\/?social_publication[^>]*>/gi,'');let decisions={};
  if(blocks.length===1&&blocks[0].length<400)try{const parsed=JSON.parse(blocks[0]);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&Object.keys(parsed).every(k=>['qzone','signature'].includes(k))&&Object.values(parsed).every(v=>['accept','later','decline'].includes(v)))decisions=parsed;}catch{}
  return{clean:clean.trim(),decisions};
}
export function publicationReply(clean,results){
  if(!results?.length)return clean;
  const successful=results.filter(r=>r.status==='success').map(r=>r.kind);
  if(successful.length===2)return'说说发好啦，签名也换了。';
  if(successful.includes('qzone'))return'好啦，刚发了一条。';
  if(successful.includes('signature'))return'签名换好啦。';
  if(results.some(r=>r.status==='unconfirmed'))return'想发来着，但这次没确认成功，先不重复试啦。';
  if(/(?:发好|发了|改好|更新了|已发布|已修改)/.test(clean))return'我先看看发什么合适，有想法再动。';
  return clean||'我再酝酿一会儿呀。';
}
