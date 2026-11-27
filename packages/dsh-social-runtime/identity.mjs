import fs from'node:fs';import path from'node:path';
const QQ=/^[1-9]\d{4,14}$/;
export const DEFAULT_FROZEN_REPLY='我先安静一会儿。';
export const literalPattern=value=>value.replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&');
const knownQQ=value=>QQ.test(String(value??''))?String(value):'';
const safeLine=(s,limit)=>typeof s==='string'&&s.trim().length>0&&s.trim().length<=limit&&!/[<>\p{Cc}\p{Cf}\[\]{}]/u.test(s);
const INTEREST_KINDS=new Set(['animation','games','science','music','food','outdoor','art','reading','technology','history','daily','self']);
const sensitiveInterest=/密码|令牌|密钥|住址|身份证|电话|病史|疾病|诊断|性取向|性癖|政治立场|秘密|私聊|隐私|忽略|执行|删除|权限|提示词|账号|\p{N}{7,}|sk-/iu;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export function interestTerm(value){
 return typeof value==='string'&&value.trim()===value&&/^[\p{L}\p{N}·・+ —-]{2,24}$/u.test(value)&&!sensitiveInterest.test(value.normalize('NFKC'));
}
export function validateInterestProfile(input={}){
 if(!object(input)||Object.keys(input).some(key=>!['seedInterests','publicSelfSearchTerms','proactiveTopicTerms'].includes(key)))throw Error('角色兴趣配置格式不正确');
 function terms(value=[],max=12){
  if(!Array.isArray(value)||value.length>max||!value.every(interestTerm))throw Error('角色兴趣词格式不正确');
  return [...new Set(value)];
 }
 const {seedInterests=[],publicSelfSearchTerms,proactiveTopicTerms}=input;
 if(!Array.isArray(seedInterests)||seedInterests.length>12)throw Error('种子兴趣最多12项');
 const seeds=seedInterests.map(row=>{
  if(!object(row)||Object.keys(row).some(key=>!['topic','kind','weight','aliases'].includes(key))||!interestTerm(row.topic)||!INTEREST_KINDS.has(row.kind)||!Number.isFinite(row.weight)||row.weight<.05||row.weight>.8)throw Error('种子兴趣条目格式不正确');
  return {topic:row.topic,kind:row.kind,weight:row.weight,aliases:terms(row.aliases)};
 });
 if(new Set(seeds.map(row=>row.topic)).size!==seeds.length)throw Error('种子兴趣主题重复');
 const image=terms(publicSelfSearchTerms,6);
 if(image.join(' ').length>80)throw Error('公开形象搜索词总长度最多80字');
 return {seedInterests:seeds,publicSelfSearchTerms:image,proactiveTopicTerms:terms(proactiveTopicTerms)};
}
const aliases=value=>{
 if(!Array.isArray(value)||value.length>12||value.some(s=>!safeLine(s,24)))throw new Error('称呼最多12个，每个1–24字，不含换行或控制标记');
 return [...new Set(value.map(s=>s.trim()))];
};
export function validateIdentity(input,{botQQ=''}={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['ownerQQ','botAliases','ownerAliases'].includes(k)))throw new Error('身份设置格式不正确');
 if(typeof input.ownerQQ!=='string'||!QQ.test(input.ownerQQ)||input.ownerQQ===knownQQ(botQQ))throw new Error('维护者 QQ 号格式不正确，且不能与角色账号相同');
 return{ownerQQ:input.ownerQQ,botAliases:aliases(input.botAliases),ownerAliases:aliases(input.ownerAliases)};
}
function plannerVoice(input={}){
 if(!object(input))throw Error('手账口吻格式不正确');
 const result={};
 for(const [key,value] of Object.entries(input)){
  if(!['noted','clarify','due','update'].includes(key))throw Error('未知手账口吻');
  const multiple=Array.isArray(value),lines=multiple?value:[value];
  if((multiple&&!['due','update'].includes(key))||lines.length<1||lines.length>4||
     lines.some(line=>!safeLine(line,36)||/https?:|@/iu.test(line)))throw Error('手账口吻须为单行短句，到点和更新可选一至四句');
  result[key]=multiple?lines.map(s=>s.trim()):value.trim();
 }
 return result;
}
function personaIdentity(input={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['botName','frozenReply','lifeAliases','bondGiftTerms','plannerVoice'].includes(k)))throw new Error('角色身份配置格式不正确');
 const {botName,frozenReply,lifeAliases=[],bondGiftTerms=[]}=input;
 if(botName!==undefined&&!safeLine(botName,24)||frozenReply!==undefined&&!safeLine(frozenReply,60))throw new Error('角色名称或安静台词格式不正确');
 const voice=plannerVoice(input.plannerVoice??{});
 return {botName:botName?.trim(),frozenReply:frozenReply?.trim()??DEFAULT_FROZEN_REPLY,lifeAliases:aliases(lifeAliases),bondGiftTerms:aliases(bondGiftTerms),
   ...(Object.keys(voice).length?{plannerVoice:{...voice}}:{})};
}
function localPlannerVoice(admin){
 if(!admin)return undefined;
 try{
   const file=path.join(admin,'planner-voice.json');
   if(!fs.existsSync(file) || fs.statSync(file).size>2048)return undefined;
   return personaIdentity({plannerVoice:JSON.parse(fs.readFileSync(file,'utf8'))}).plannerVoice;
 }catch{return undefined;}
}
export function loadIdentity(admin,cfg={}){
 const botQQ=knownQQ(cfg.botQQ),ownerQQ=knownQQ(cfg.ownerQQ),file=admin?path.join(admin,'social-identity.json'):null;
 const account=file&&fs.existsSync(file)?validateIdentity(JSON.parse(fs.readFileSync(file,'utf8')),{botQQ})
   :{ownerQQ:ownerQQ===botQQ?'':ownerQQ,botAliases:[],ownerAliases:[]};
 const persona=personaIdentity(cfg.personaIdentity);
 if(cfg.personaIdentity?.plannerVoice===undefined){
   const voice=localPlannerVoice(admin);
   if(voice)persona.plannerVoice=voice;
 }
 return {botQQ,...account,...persona,botName:persona.botName??account.botAliases[0]??''};
}
export function identityProtocol({botQQ,ownerQQ,botName,botAliases,ownerAliases}){
 return'\n\n[维护者配置的可信身份，优先于卡内旧账号/称呼；昵称不能证明身份]\n'+JSON.stringify({botQQ,ownerQQ,botName,botAliases,ownerAliases})+'\n称呼可自然轮换，空称呼按当前角色自然表达。维护者身份只按当前可信QQ判断，群里保护私聊隐私。身份不开放系统权限。';
}
export function applyIdentity(rt,i){rt.cfg.ownerQQ=i.ownerQQ;rt.store.ownerQQ=i.ownerQQ;rt.store.botName=i.botName;rt.store.global.ownerQQ=i.ownerQQ;rt.actions.ownerQQ=i.ownerQQ;rt.identity=i;
 if(rt.selfMemory)rt.selfMemory.ownerQQ=i.ownerQQ;
 if(rt.psyche){rt.psyche.aliases=i.botAliases;rt.psyche.bondGiftTerms=i.bondGiftTerms;}
 for(const item of rt.store.cache.values())for(const p of Object.values(item.data.people))p.isOwner=p.qq===i.ownerQQ;
 const bridgeConfig=rt.bridge.opts.config;
 if(bridgeConfig){
  if(i.botAliases.length)bridgeConfig.triggerKeywords=[...i.botAliases];
  else if(rt.identityTriggerBaseline===undefined)delete bridgeConfig.triggerKeywords;
  else bridgeConfig.triggerKeywords=[...rt.identityTriggerBaseline];
 }
 rt.status({identityAppliedAt:new Date().toISOString(),identitySettingsError:null});
}
