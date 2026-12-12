import http from'node:http';import fs from'node:fs';import path from'node:path';import crypto from'node:crypto';import{fileURLToPath}from'node:url';
import{base,paths,privateHost}from'./paths.mjs';import{Services,SERVICE_ACTIONS,unmanagedStatus,localWakePlan}from'./services.mjs';import{continuity,settings,saveSettings,identity,saveIdentity,people,person,runtime,gallery,memeReview,reviewMeme,memeFile,editMeme,uploadMeme,expansion,saveTarget,videos,commandVideo,globalSettings,forumReading,commandForumReading,curiosity,commandCuriosity,groupCulture,commandGroupCulture}from'./data.mjs';import {VoiceLab} from './voice-lab.mjs';
import {VoiceLibrary} from './voice-library.mjs';
import{CuriosityError}from'./curiosity-view.mjs';
import {UserCollections} from '../packages/dsh-social-runtime/user-collections.mjs';
import {consoleReminders} from './reminders.mjs';
import {plannerAccess,guidePersona} from './data.mjs';
import{GroupCultureError}from'./group-culture-view.mjs';
import{LurkingRetryError}from'./lurking-retry-view.mjs';
import{retryLurking}from'./data.mjs';
import {oneBotView,saveOneBot,OneBotConfigError} from './onebot-view.mjs';
import {QzoneReader,QzoneReadError} from './qzone-reader.mjs';
import{withContinuityAvailability}from'./continuity-availability.mjs';
import{memorySource}from'./data.mjs';
import {readContextRenewal, requestContextRenewal} from '../packages/dsh-social-runtime/context-renewal.mjs';
import {SongError,SongPreviews} from './song-preview.mjs';
import {Jukebox} from './jukebox.mjs';
import {qqSongApi} from './qq-song-api.mjs';
import {uploadRecording} from './jukebox-upload.mjs';
import {MusicAccounts,MusicAccountError,musicAccountApi} from './music-accounts.mjs';
import {QQMusicWebLogin} from './qq-music-web-login.mjs';
import {qqMusicRequesterBrowser} from './qq-music-web-browser.mjs';
import {ARTWORK_ORIGINS} from './music-artwork.mjs';
import './public/companion-topics.js';
import './public/companion-settings.js';
import './public/companion-knowledge.js';
import {projectGuidePersona,localGuideExplanation,explainGuideCard,explainGuideQuestion} from './companion-explanation.mjs';
import {handbookHtml} from './companion-handbook.mjs';
import {createCompanionProvider} from './companion-provider.mjs';
import {companionArt} from './companion-art.mjs';
import {createAvatarReader} from '../packages/dsh-social-runtime/qq-avatars.mjs';
import {StringDecoder} from 'node:string_decoder';
import {createAgentBridge} from './agent-bridge.mjs';
import {createWeixinConsole} from './weixin.mjs';
const guideKnowledge=globalThis.CompanionKnowledge;
const contextRenewal = () => readContextRenewal(paths.root, paths.admin);
const renewContext = input => requestContextRenewal(paths.root, paths.admin, input);
const oneBot = () => oneBotView(paths.admin);
const configureOneBot = input => saveOneBot(paths.admin,input);
function streamSong(file,req,res,contentType='audio/wav'){
 const size=fs.statSync(file).size;
 let start=0,end=size-1;
 const headers={'content-type':contentType,'accept-ranges':'bytes'};
 const range=req.headers.range;
 if(range){
  const m=/^bytes=(\d*)-(\d*)$/i.exec(range);
  if(m){
   start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
   end=m[1]&&m[2]?Math.min(Number(m[2]),size-1):size-1;
  }
  if(!m||(!m[1]&&!m[2])||start>end||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)){
   res.writeHead(416,{...headers,'content-range':'bytes */'+size});return res.end();
  }
  headers['content-range']=`bytes ${start}-${end}/${size}`;
 }
 res.writeHead(range?206:200,{...headers,'content-length':end-start+1});
 if(req.method==='HEAD')return res.end();
 const stream=fs.createReadStream(file,{start,end});
 stream.on('error',error=>res.destroy(error));res.on('close',()=>stream.destroy());stream.pipe(res);
}
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.jpg':'image/jpeg','.png':'image/png','.gif':'image/gif','.webp':'image/webp'};
mime['.mjs']=mime['.js'];
const consolePolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
// The installed console permits artwork from the source adapters' fixed origins.
const artworkPolicy = consolePolicy.replace("img-src 'self' blob:", "img-src 'self' blob: " + ARTWORK_ORIGINS.join(' '));
export function createConsole({services,readAgentUsage,voiceLab,voiceLibrary,songPreviews,jukebox,accounts,qqMusicWebLogin,qzoneReader,readAvatar=createAvatarReader(),guideProvider=createCompanionProvider(),data={continuity,settings,saveSettings,identity,guidePersona,saveIdentity,people,person,runtime,gallery,memeReview,reviewMeme,memeFile,editMeme,uploadMeme,expansion,saveTarget,retryLurking,videos,commandVideo,globalSettings,contextRenewal,renewContext,forumReading,commandForumReading,curiosity,commandCuriosity,groupCulture,commandGroupCulture,oneBot,configureOneBot}}={}){
 if(!paths.root)throw Error('请将 SOCIAL_CONSOLE_DEPLOYMENT 指向已初始化的部署文件');
 const managed=paths.managed;
 const weixin=createWeixinConsole(paths.admin);
 const externalAgent=createAgentBridge(paths.admin,{readUsage:readAgentUsage,identity:()=>data.identity(),plannerRoot:paths.root});
 const guideArt=companionArt(paths.admin);
 voiceLab??=new VoiceLab({paths,settings:()=>data.settings()});
 const usesCosy=()=>{
  const voice=voiceLab.snapshot?.(), engine=voice?.chatEngine??voice?.savedEngine;
  return ['cosyvoice3','indextts25'].includes(engine) ? engine : false;
 };
 voiceLibrary??=new VoiceLibrary(paths.admin);
 qzoneReader??=new QzoneReader(paths);
 if(managed){
  services??=new Services({usesCosy});
  services.wakeExternalAgent=()=>externalAgent.wakeSelected();
  songPreviews??=new SongPreviews();
  jukebox??=new Jukebox({previews:songPreviews});
  accounts??=jukebox.musicSources?.accounts??new MusicAccounts({admin:paths.admin});
  qqMusicWebLogin??=new QQMusicWebLogin();
 }
 const nonce=crypto.randomBytes(32).toString('hex');
 const guideCalls=[];
 let guideBusy=false;
 function currentGuidePersona(){
  try{return data.guidePersona?.()??projectGuidePersona({});}
  catch{return projectGuidePersona({});}
 }
 function guideBootstrap(){
  const persona=currentGuidePersona();
  const skin=guideArt.descriptor();
  return {revision:guideKnowledge.revision,name:persona.name,modelAvailable:guideProvider.available===true,...(skin?{skin}:{}),
   local:Object.fromEntries(guideKnowledge.entries.map(entry=>[entry.id,localGuideExplanation(entry,persona)]))};
 }
 const server=http.createServer(async(req,res)=>{
  const origin='http://127.0.0.1:'+server.address().port;
  const json=(code,value)=>{res.writeHead(code,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',consolePolicy);
  try{
   if(!['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+server.address().port||req.headers['sec-fetch-site']==='cross-site')return json(403,{error:'仅允许本机控制台访问'});
   const url=new URL(req.url,origin),route=url.pathname;
   const agentRoute=route==='/api/external-agent';
   const wxRoute=route==='/api/weixin';
   if(wxRoute&&(req.method!=='POST'||url.search||req.headers['sec-fetch-site']==='same-site'))return json(403,{error:'请从本机控制台连接微信'});
   if(agentRoute){
    if(url.search||req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin)return json(403,{error:'外部 Agent 仅限本机控制台'});
    if(req.method==='GET')return json(200,externalAgent.view());
    if(req.method!=='POST')return json(405,{error:'请求方式有误'});
   }
   if(route.startsWith('/api/chat-avatar/')){
    if(req.method!=='GET'||url.search||req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin)
     return json(403,{error:'头像仅限当前控制台'});
    const side=route.slice('/api/chat-avatar/'.length);
    if(side!=='owner'&&side!=='role')return json(404,{error:'没有这个头像'});
    const field=side==='owner'?'ownerQQ':'botQQ', qq=data.identity()[field];
    const avatar=await readAvatar(qq);
    if(!avatar||data.identity()[field]!==qq)return json(404,{error:'暂无头像'});
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.writeHead(200,{'content-type':avatar.type,'content-length':avatar.bytes.length});
    return res.end(avatar.bytes);
   }
   if(route.startsWith('/art/companion/')){
    if(!['GET','HEAD'].includes(req.method))return json(405,{error:'只支持读取向导外观'});
    if(url.search||req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin)
     return json(403,{error:'仅限当前控制台'});
    if(guideArt.send(route,req,res))return;
    return json(404,{error:'外观资源不可用'});
   }
   const guideRoute=route==='/api/companion-explain';
   if(guideRoute&&(req.method!=='POST'||url.search||req.headers['sec-fetch-site']==='same-site'))return json(403,{error:'请从当前控制台请求一次讲解'});
   const voiceRead=route==='/api/voice-lab', voiceDefault=route==='/api/voice-lab/default', voicePreview=route==='/api/voice-preview';
   const voiceConfig=route==='/api/voice-lab/config';
   const voiceRoute=voiceRead||voiceDefault||voicePreview||voiceConfig;
   if(voiceRoute){
    if(url.search||req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin)return json(403,{error:'试听只向当前本机控制台开放'});
    if(voiceRead&&req.method!=='GET'||!voiceRead&&req.method!=='POST')return json(405,{error:'试听接口请求方式有误'});
    if(voiceRead)return json(200,voiceLab.snapshot());
   }
   const qqSong=route.startsWith('/api/qq-song/');
   const hostFeature=qqSong||route.startsWith('/api/song-preview')||route.startsWith('/api/jukebox')||route.startsWith('/api/music-accounts/')||route==='/api/action';
   if((route==='/api/song-preview'||route.startsWith('/api/song-preview/')||route.startsWith('/api/jukebox')||route.startsWith('/api/music-accounts/')||qqSong)&&
      (req.headers['sec-fetch-site']==='same-site'||(req.headers.origin&&req.headers.origin!==origin)))
     return json(403,{error:'歌声试听仅限当前本机控制台'});
   if(qqSong&&(req.headers.origin!==origin||req.headers['x-console-key']!==nonce))return json(403,{error:'点歌请求校验失败'});
   if(!managed&&hostFeature){
    if(req.method==='POST'&&(req.headers.origin!==origin||req.headers['x-console-key']!==nonce))return json(403,{error:'请求校验未通过，请刷新页面'});
    return json(503,{error:'本机安装候选未配置进程管理或音频服务'});
   }
   const forumRoute=route==='/api/forum-reading';
   if(forumRoute&&(req.method!=='POST'||url.search||req.headers['sec-fetch-site']==='same-site'))
    return json(403,{error:'请在当前控制台打开公开阅读记录。'});
   const curiosityRoute=route==='/api/curiosity';
   if(curiosityRoute&&(req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin))
    return json(403,{error:'兴趣记录仅限当前本机控制台'});
   const groupCultureRoute=route==='/api/group-culture';
   const lurkingRetryRoute=route==='/api/lurking-retry';
   if(lurkingRetryRoute&&(url.searchParams.size||req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin))
    return json(403,{error:'潜水重试仅限当前本机控制台'});
   const oneBotRoute=route==='/api/onebot';
   const collectionRoute=route==='/api/my-collections';
   const memorySourceRoute=route==='/api/continuity/source';
   if(memorySourceRoute&&(req.method!=='POST'||url.searchParams.size||req.headers['sec-fetch-site']==='same-site'))
    return json(403,{error:'只可从当前本机控制台查看记忆出处'});
   const reminderRoute=route==='/api/my-reminders';
   if(reminderRoute&&(req.method!=='POST'||url.searchParams.size||req.headers['sec-fetch-site']==='same-site'))
    return json(403,{error:'请从本机控制台管理自己的提醒。'});
   if(collectionRoute && (req.method!=='POST'||url.searchParams.size||req.headers['sec-fetch-site']==='same-site'))
    return json(403,{error:'请从本机控制台打开自己的收藏。'});
   const qzoneRoute=route.startsWith('/api/qzone/');
   if(qzoneRoute){
    if(req.method!=='POST')return json(405,{error:'好友动态仅通过控制台按钮读取'});
    if(url.searchParams.size||req.headers['sec-fetch-site']==='same-site'||req.headers.origin!==origin||req.headers['x-console-key']!==nonce)
     return json(403,{error:'好友动态仅限当前本机控制台'});
    if(!['status','friends','settings','posts','detail'].includes(route.slice('/api/qzone/'.length)))return json(404,{error:'接口不存在'});
   }
   if(oneBotRoute&&(url.searchParams.size||req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin))
    return json(403,{error:'QQ 连接设置仅限当前本机控制台'});
   if(groupCultureRoute&&(req.headers['sec-fetch-site']==='same-site'||req.headers.origin&&req.headers.origin!==origin))
    return json(403,{error:'群内用法仅限当前本机控制台'});
   if(req.method==='POST'){
    if(route==='/api/jukebox-upload'){
     if(req.headers.origin!==origin||req.headers['x-console-key']!==nonce)return json(403,{error:'请求校验未通过，请刷新页面'});
     return json(201,await uploadRecording(jukebox,req));
    }
    if(req.headers.origin!==origin||req.headers['x-console-key']!==nonce||!/^application\/json/.test(req.headers['content-type']??''))return json(403,{error:'请求校验未通过，请刷新页面'});
    if(groupCultureRoute&&url.searchParams.size)return json(400,{error:'更新范围只接受请求中的群聊'});
    const limit=wxRoute?1024:agentRoute?8192:voiceConfig?131072:voiceRoute?4096:(guideRoute||memorySourceRoute)?2048:oneBotRoute?65536:(collectionRoute||reminderRoute||qzoneRoute||route.startsWith('/api/jukebox')||route.startsWith('/api/music-accounts/')||route==='/api/song-preview/prepare'||qqSong||forumRoute||curiosityRoute||groupCultureRoute||lurkingRetryRoute)?8192:(route==='/api/song-preview'?25:12)*1024*1024;
    if(Number(req.headers['content-length'])>limit)return json(413,{error:'上传文件过大'});
    const decoder=new StringDecoder('utf8');
    let body='',size=0;
    for await(const chunk of req){
     size+=chunk.length;
     if(size>limit)return json(413,{error:'上传文件过大'});
     body+=decoder.write(chunk);
    }
    const input=JSON.parse((body+decoder.end())||'{}');
    if(wxRoute){
     try{return json(200,input.action==='status'?weixin.view():await weixin.command(input));}
     catch{return json(400,{error:'微信连接未更新，请检查本机权限或重新扫码。'});}
    }
    if(memorySourceRoute){
     if(!input||typeof input!=='object'||Array.isArray(input)||
        Object.keys(input).some(key=>!['scope','id','kind','qq'].includes(key)||typeof input[key]!=='string')||
        !/^(?:private|group):[1-9]\d{4,14}$/.test(input.scope??'')||!input.id||!input.kind)
      return json(400,{error:'请选择一条当前会话的记忆'});
     const source=memorySource(input);
     return source?json(200,source):json(404,{error:'这条记忆的原文暂不可用。可返回查看已保存的摘要。'});
    }
    if(agentRoute){
     if(!managed&&!['save','policy','preferences','rehearse','global-routing'].includes(input?.action))return json(503,{error:'请在已初始化的受管控制台检查外部 Agent'});
     return json(200,await externalAgent.command(input));
    }
    if(guideRoute){
     const lookup=input?.lookup===true;
     const entry=guideKnowledge.get(input?.id);
     const selector=lookup?'lookup':'id';
     if((!lookup&&!entry)||input.revision!==guideKnowledge.revision||input.requested!==true||typeof input.question!=='string'||
        !input.question.trim()||input.question.length>240||Object.keys(input).some(k=>![selector,'revision','requested','question'].includes(k)))
      return json(400,{error:'讲解需要本版操作卡和本次问题'});
     const persona=currentGuidePersona();
     const candidates=lookup?guideKnowledge.rank(input.question,{roleName:persona.name,limit:3}):[];
     const local=reason=>json(200,lookup?{source:'local',reason,cardId:null,text:''}:{source:'local',reason,text:localGuideExplanation(entry,persona)});
     if(lookup&&!candidates.length)return local('no_material');
     if(guideProvider.available!==true)return local('provider_unavailable');
     const now=Date.now();
     while(guideCalls.length && guideCalls[0]<=now-3600000)guideCalls.shift();
     if(guideBusy || guideCalls.length>=2)return local('limit');
     guideBusy=true;guideCalls.push(now);
     const stop=new AbortController(),cancel=()=>stop.abort();
     res.once('close',cancel);
     try{
      const options={question:input.question,persona,provider:guideProvider,signal:stop.signal};
      const result=lookup ? await explainGuideQuestion({entries:candidates,...options}) : await explainGuideCard({entry,...options});
      if(!res.destroyed)json(200,result);
     }finally{res.off('close',cancel);guideBusy=false;}
     return;
    }
    if(oneBotRoute)return json(200,data.configureOneBot(input));
    if(reminderRoute){
      const id=data.identity(), {remindersEnabled,quietHours}=data.settings();
      const {code,body}=consoleReminders(paths.root,id,input,quietHours,{enabled:remindersEnabled,access:()=>plannerAccess(id)});
      return json(code,body);
    }
    if(collectionRoute){
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['query','status'].includes(key))||
         typeof input.query!=='string'||input.query.length>160||!['all','unread','seen'].includes(input.status))
        return json(400,{error:'请选择收藏状态，搜索词最多 160 字。'});
      const {botQQ,ownerQQ}=data.identity();
      if(!ownerQQ||!botQQ)return json(409,{error:'请先在「角色与称呼」设置维护者和角色身份。'});
      try{
        const actor={account:botQQ,owner:ownerQQ,scope:'private:'+ownerQQ};
        const rows=await new UserCollections(paths.root).search(actor,{query:input.query,status:input.status,limit:12});
        return json(200,{rows:rows.map(({title,url,note,status,kind,imageStatus,sourceState})=>({title,url,note,status,kind,imageStatus,sourceState}))});
      }catch{return json(503,{error:'收藏清单暂时无法读取，请稍后刷新。'});}
    }
    if(qzoneRoute)return json(200,await qzoneReader.request(route.slice('/api/qzone/'.length),input));
    if(route.startsWith('/api/music-accounts/web-')){
      const action=route.slice('/api/music-accounts/web-'.length);
      if(url.searchParams.size||!['status','open','check','close'].includes(action)||!input||typeof input!=='object'||
         Array.isArray(input)||Object.keys(input).length)throw new MusicAccountError('unavailable',400);
      if(action==='open'){
        const preferredBrowser=qqMusicRequesterBrowser(req.headers['user-agent'],req.headers['sec-ch-ua']);
        return json(200,await qqMusicWebLogin.open(preferredBrowser));
      }
      return json(200,await qqMusicWebLogin[action]());
    }
    if(route.startsWith('/api/music-accounts/'))return await musicAccountApi({manager:accounts,route,input,json,res});
    if(route==='/api/song-preview/prepare'){
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)return json(400,{error:'歌声预检不接受额外参数'});
     return json(200,{engine:await services.seedReadiness.prepare()});
    }
    if(route==='/api/song-preview')return json(202,{job:songPreviews.start(input)});
    if(qqSong)return await qqSongApi({route,method:'POST',input,jukebox,json,res});
    if(route==='/api/jukebox-settings')return json(200,jukebox.configure(input));
    if(route==='/api/jukebox-search')return json(200,await jukebox.searchPage(input.query,input.online??false));
    if(route==='/api/jukebox-import')return json(200,await jukebox.import(input.id));
    if(route==='/api/jukebox-source-import')return json(200,await jukebox.importSource(input));
    if(route==='/api/jukebox-preview'){
      if(!input||Object.keys(input).some(k=>!['id','start','seconds','mode','performance'].includes(k)))throw new SongError(400,'曲库试听参数无效');
      return json(202,jukebox.submit(input));
    }
    if(route==='/api/action'){if(!input||Object.keys(input).some(k=>k!=='action')||!SERVICE_ACTIONS.includes(input.action))return json(400,{error:'不允许的操作'});return json(202,{job:services.begin(input.action)});}
    if(route==='/api/video-command')return json(200,data.commandVideo(input));
    if(forumRoute){
     if(!input||typeof input!=='object'||Array.isArray(input))return json(400,{error:'阅读操作无效'});
     const fields=Object.keys(input);
     if(input.action==='view'&&fields.length===1)return json(200,data.forumReading());
     const valid=input.action==='assign'?fields.every(k=>['action','topic','url'].includes(k))&&
      [input.topic,input.url].some(v=>typeof v==='string'&&v.trim())&&
      (input.topic===undefined||typeof input.topic==='string'&&[...input.topic].length<=24)&&
      (input.url===undefined||typeof input.url==='string'&&input.url.length<=800):
      input.action==='stop'&&fields.length===2&&typeof input.id==='string'&&input.id.length>0&&input.id.length<=120;
     if(!valid)return json(400,{error:'请填写公开主题或公开帖子地址，或选择要停止的主题。'});
     if(!data.commandForumReading(input))return json(input.action==='stop'?409:400,{error:input.action==='stop'?'这项主题已变化，请刷新记录。':'未保存。请使用可公开搜索的主题或有效的公开帖子地址。'});
     return json(200,data.forumReading());
    }
    if(curiosityRoute)return json(200,data.commandCuriosity(input));
    if(groupCultureRoute)return json(200,data.commandGroupCulture(input));
    if(lurkingRetryRoute)return json(202,data.retryLurking(input));
    if(route==='/api/settings')return json(200,{settings:data.saveSettings(input)});
    if(route==='/api/identity')return json(200,{identity:data.saveIdentity(input)});
    if(route==='/api/context-renewal')return json(202,data.renewContext(input));
    if(route==='/api/social-targets')return json(200,{target:data.saveTarget(input)});
    if(route==='/api/memes/review')return json(200,data.reviewMeme(input));
    if(route==='/api/memes/edit')return json(200,data.editMeme(input));
    if(route==='/api/memes/upload')return json(200,data.uploadMeme(input));
    if(voiceConfig)return json(200,await voiceLibrary.handle(input));
    if(voiceDefault){
     if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['engine','reference'].includes(k))||typeof input.engine!=='string'||(Object.hasOwn(input,'reference')&&typeof input.reference!=='string'))
      return json(400,{error:'请选择本机已接入的试听引擎'});
     return json(200,voiceLab.saveDefault(input.engine,input.reference));
    }
    if(voicePreview){
     const stop=new AbortController(),cancel=()=>stop.abort();
     res.once('close',cancel);
     try{
      const audio=await voiceLab.preview(input,{signal:stop.signal});
      if(!res.destroyed){res.writeHead(200,{'content-type':'audio/wav','content-length':audio.length});res.end(audio);}
     }finally{res.off('close',cancel);}
     return;
    }return json(404,{error:'接口不存在'});
   }
   if(req.method!=='GET'&&req.method!=='HEAD')return json(405,{error:'请求方法不支持'});
   if(route==='/guide/handbook'&&!url.search){
    const manual=fs.readFileSync(new URL('../docs/CONSOLE_GUIDE_KNOWLEDGE.md',import.meta.url),'utf8');
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    return res.end(req.method==='HEAD'?undefined:handbookHtml(manual));
   }
   if(route==='/api/session')return json(200,{key:nonce,guide:guideBootstrap()});
   if(route==='/api/song-preview')return json(200,{...songPreviews.snapshot(),engine:services.seedReadiness?.snapshot()});
   if(qqSong)return await qqSongApi({route,method:req.method,jukebox,json,res});
   if(route==='/api/jukebox')return json(200,jukebox.snapshot());
   const originalAudio=/^\/api\/jukebox-playback\/([a-f0-9-]{36})\/original\.mp3$/.exec(route);
   if(originalAudio){
    const file=jukebox.playbackAudio(originalAudio[1]);
    if(!file)return json(404,{error:'此原录音试听目前不可用'});
    return streamSong(file,req,res,'audio/mpeg');
   }
   const songAudio=/^\/api\/song-preview\/([a-f0-9-]{36})\/(vocal|mix)\.wav$/.exec(route);
   if(songAudio){
    const file=songPreviews.audio(songAudio[1],songAudio[2]);
    if(!file)return json(404,{error:'这段试听目前不可用'});
    return streamSong(file,req,res);
   }
   if(route==='/api/status'){
    const wake=localWakePlan(paths,usesCosy());
    let home={reply:null,wake:{...wake,launchers:null}};
    try{
      const {reply,launchers}=externalAgent.overview();
      home={reply,wake:{...wake,launchers:managed?launchers:[]}};
    }catch{/* Keep the other service readings available if the Agent settings cannot be read. */}
    home.voiceEnabled=data.settings?.()?.voiceEnabled;
    return json(200,{home,managedServices:managed,services:managed?await services.status():unmanagedStatus(),qqConnection:data.oneBot?.()??null,runtime:data.runtime(),job:managed?services.job:null,events:managed?services.history:[]});
   }
   if(oneBotRoute)return json(200,data.oneBot());
   if(route==='/api/settings')return json(200,{settings:data.settings()});
   if(route==='/api/continuity'){
    const view=data.continuity({scope:url.searchParams.get('scope')??undefined,qq:url.searchParams.get('qq')??undefined,details:url.searchParams.get('details')==='1'});
    let live;try{if(managed)live=await services.status?.();}catch{}
    return json(200,withContinuityAvailability(view,live));
   }
   if(route==='/api/identity')return json(200,{identity:data.identity()});
   if(route==='/api/context-renewal')return json(200,data.contextRenewal());
   if(curiosityRoute){
    if(url.searchParams.size>1||[...url.searchParams.keys()].some(key=>key!=='scope'))return json(400,{error:'兴趣查询只接受一个来源范围'});
    return json(200,data.curiosity(url.searchParams.get('scope')??'self'));
   }
   if(groupCultureRoute){
    if(url.searchParams.size!==1||!url.searchParams.has('scope'))return json(400,{error:'请选择一个已有群聊'});
    return json(200,data.groupCulture(url.searchParams.get('scope')));
   }
   if(route==='/api/global-settings'){
    const view=data.globalSettings();
    let live;
    try {
     if(managed)live=await services.status?.();
     else {
      const connection=data.oneBot?.().connection;
      if(connection)live={dsh:{ready:connection.fresh&&!connection.stoppedAt},napcat:{ready:connection.ready}};
     }
    }catch{}
    return json(200,withContinuityAvailability(view,live));
   }
   if(route==='/api/videos'){const view=data.videos();let live;try{if(managed)live=await services.status?.();}catch{}const ack=withContinuityAvailability({applied:view.selectionReportedApplied,reportedStoppedAt:view.reportedStoppedAt},live);return json(200,{...view,selectionApplied:ack.applied,selectionAvailability:ack.availability});}
   if(route==='/api/expansion')return json(200,data.expansion());
   if(route==='/api/people')return json(200,{people:data.people(url.searchParams.get('query')??'')});
   if(/^\/api\/people\/[1-9]\d{4,14}$/.test(route))return json(200,{person:data.person(route.split('/').at(-1))});
   if(route==='/api/memes')return json(200,{memes:data.gallery(),review:data.memeReview?.()??null});
   const staticFiles={'/external-agent.js':'public/external-agent.js','/global-settings.js':'public/global-settings.js','/help.js':'public/help.js','/help.css':'public/help.css','/continuity.js':'public/continuity.js','/continuity.css':'public/continuity.css','/meme-library.js':'public/meme-library.js','/meme-library.css':'public/meme-library.css','/video.js':'public/video.js','/video.css':'public/video.css','/':'public/index.html','/app.js':'public/app.js','/people.js':'public/people.js','/people.css':'public/people.css','/expansion.js':'public/expansion.js','/expansion.css':'public/expansion.css','/styles.css':'public/styles.css','/icons.svg':'public/icons.svg'};
   staticFiles['/context-renewal.js']='public/context-renewal.js';
   staticFiles['/onebot.js']='public/onebot.js';
   staticFiles['/onebot.css']='public/onebot.css';
   staticFiles['/voice-lab.js']='public/voice-lab.js';
   staticFiles['/qzone.js']='public/qzone.js';
   staticFiles['/reminders.js']='public/reminders.js';
   staticFiles['/planner.js']='public/planner.js';
   staticFiles['/planner.css']='public/planner.css';
   for(const name of ['companion-topics.js','companion-settings.js','companion-knowledge.js','companion-guide.js','companion-guide.css','companion-skin.js','companion-skin.css','companion-idle.js','companion-private-skin.js','companion-private-skin.css','companion-stage.css'])staticFiles['/'+name]='public/'+name;
   staticFiles['/weixin.js']='public/weixin.js';
   staticFiles['/reminder-schedule.mjs']='../packages/dsh-social-runtime/reminder-schedule.mjs';
   for(const name of ['song-preview.js','song-preview.css','song-audio.js'])staticFiles['/'+name]='public/'+name;
   for(const name of ['jukebox.js','jukebox.css'])staticFiles['/'+name]='public/'+name;
   for(const name of ['music-accounts.js','music-accounts.css'])staticFiles['/'+name]='public/'+name;
   let file=staticFiles[route]?path.join(base,staticFiles[route]):paths.art?.[route];
   if(route==='/'&&managed){
    const source=fs.readFileSync(file,'utf8');
    const html=privateHost?privateHost.renderIndex(source):source
      .replace('data-console-mode="portable"',paths.art?.['/art/background.jpg']
        ? 'data-console-mode="standalone" data-console-backdrop'
        : 'data-console-mode="standalone"')
      .replaceAll('type="application/x-host-module"','type="module"')
      .replace('type="application/x-host-script" ','')
      .replace('<svg class="character-placeholder"><use href="/icons.svg#persona"/></svg>',
        paths.art?.['/art/profile.png']?'<img src="/art/profile.png" alt="角色头像">'
          :'<svg class="character-placeholder"><use href="/icons.svg#persona"/></svg>');
    res.setHeader('Content-Security-Policy',artworkPolicy);
    res.setHeader('Cross-Origin-Embedder-Policy','credentialless');
    res.writeHead(200,{'content-type':mime['.html'],'content-length':Buffer.byteLength(html)});
    return res.end(req.method==='HEAD'?undefined:html);
   }
   if(/^\/meme\/(?:c[a-f0-9]{20}|a[a-f0-9]{64})$/.test(route))file=data.memeFile(route.split('/').at(-1));
   if(!file||!fs.existsSync(file))return json(404,{error:'文件不存在'});const stat=fs.statSync(file);res.writeHead(200,{'content-type':mime[path.extname(file).toLowerCase()]??'application/octet-stream','content-length':stat.size});if(req.method==='HEAD')return res.end();fs.createReadStream(file).pipe(res);
  }catch(error){
   if(/^\/api\/voice-(?:lab(?:\/(?:default|config))?|preview)(?:\?|$)/.test(req.url??'')){
    if(res.destroyed||res.headersSent)return;
    const expected=[400,409,413,422,500,502,503,504].includes(error?.statusCode);
    return json(expected?error.statusCode:400,{error:expected?error.message:'本机试听操作未完成，请检查引擎配置和连接。'});
   }
   if(!res.headersSent&&/^\/api\/companion-explain(?:\?|$)/.test(req.url??''))return json(400,{error:'本次讲解未能完成，可继续查看本地操作卡'});
   if(!res.headersSent&&/^\/api\/qzone\//.test(req.url??'')){
    if(error instanceof QzoneReadError)return json(error.status,{error:error.message,code:error.code});
    return json(400,{error:'好友动态操作未完成，请检查本机配置和请求格式。'});
   }
   const controlled=error instanceof SongError||error instanceof MusicAccountError||error instanceof CuriosityError||error instanceof GroupCultureError||error instanceof LurkingRetryError||error instanceof OneBotConfigError;const message=controlled?error.message:/^\/api\/onebot(?:\?|$)/.test(req.url??'')?'QQ 连接设置未保存，请检查输入格式或本机配置文件':routeError(error);if(!res.headersSent)json(controlled?error.status:400,{error:message});else res.end();}
 });
 let supervisor;
 if(managed)server.on('listening',()=>{externalAgent.startMonitor();supervisor=setInterval(()=>services.supervise().catch(()=>{}),20000);supervisor.unref();});
 server.on('close',()=>{
  clearInterval(supervisor);externalAgent.stopMonitor();
  weixin.cancel();
  if(managed){accounts.dispose?.();void qqMusicWebLogin.dispose();}
  if(paths.standalone)void services.dispose?.();
 });
 return server;
}
function routeError(e){return /设置|开关|数值|静默|格式|表情|标签|描述|上一|上传|只接受|台词|QQ|称呼|身份/.test(e.message)?e.message:'操作未完成，请检查服务状态后重试';}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const raw=String(paths.consolePort??process.env.SOCIAL_CONSOLE_PORT??3210),port=Number(raw);
 if(!/^\d{1,5}$/.test(raw)||port>65535)throw Error('控制台端口格式不正确');
 const server=createConsole();
 const stop=()=>{server.close();server.closeAllConnections();};
 process.once('SIGINT',stop);
 process.once('SIGTERM',stop);
 server.listen(port,'127.0.0.1',()=>console.log('Social Console: http://127.0.0.1:'+server.address().port));
 server.on('error',e=>{console.error(e.code==='EADDRINUSE'?'控制台端口已占用':'控制台启动失败');process.exitCode=1;});
}
