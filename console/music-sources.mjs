import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {searchQQSongs,resolveQQSong} from './music-qq.mjs';
import {searchNetEaseSongs,resolveNetEaseSong,lookupNetEaseCovers} from './music-netease.mjs';
import {searchBilibiliSongs,resolveBilibiliSong} from './music-bilibili.mjs';
import {createMusicTransport} from './music-transport.mjs';

const run=promisify(execFile), maxBytes=32*1024*1024;
const names={qq:'QQ 音乐',netease:'网易云',bilibili:'B站'};
const sources={qq:{search:searchQQSongs,resolve:resolveQQSong},netease:{search:searchNetEaseSongs,resolve:resolveNetEaseSong},bilibili:{search:searchBilibiliSongs,resolve:resolveBilibiliSong}};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const clean=(s,n)=>String(s??'').normalize('NFC').replace(/[<>:"/\\|?*\p{C}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,n).replace(/[ .]+$/,'');
const fail=(message,code='MUSIC_UNAVAILABLE')=>Object.assign(Error(message),{code});
const locks=new Set();
export function isBilibiliQuery(query){return typeof query==='string'&&(/^(?:BV[\da-zA-Z]{10})(?::[1-9]\d{0,2})?$/.test(query.trim())||/^https:\/\/(?:www\.|m\.)?bilibili\.com\/video\/BV/.test(query.trim()));}
function checked(provider,id){
  if(!Object.hasOwn(sources,provider)||typeof id!=='string'||!({qq:/^[a-zA-Z0-9]{14}$/,netease:/^[1-9]\d{0,14}$/,bilibili:/^BV[\da-zA-Z]{10}:[1-9]\d{0,2}$/}[provider]).test(id))throw fail('音源版本编号无效');
}
function regular(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw fail('缓存文件已被替换');return s;}
const identity=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String).join('/');
function readRegular(file,limit){
  const before=fs.lstatSync(file,{bigint:true});
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size>BigInt(limit))throw fail('缓存文件已被替换');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  try{
    if(identity(fs.fstatSync(fd,{bigint:true}))!==identity(before))throw fail('缓存文件在读取时发生变化');
    const bytes=fs.readFileSync(fd);
    if(bytes.length!==Number(before.size)||identity(fs.fstatSync(fd,{bigint:true}))!==identity(before)||
      identity(fs.lstatSync(file,{bigint:true}))!==identity(before))throw fail('缓存文件在读取时发生变化');
    return bytes;
  }finally{fs.closeSync(fd);}
}
function sourcePage(provider,id){
  if(provider==='qq')return 'https://y.qq.com/n/ryqq/songDetail/'+id;
  if(provider==='netease')return 'https://music.163.com/#/song?id='+id;
  const [bv,part]=id.split(':');return 'https://www.bilibili.com/video/'+bv+'/?p='+part;
}
function quota(directory,extra){
  const rows=fs.readdirSync(directory,{withFileTypes:true}).filter(e=>e.isFile()&&/ \[(?:net-(?:qq|netease|bilibili)-[a-f0-9]{16}|wm-\d+)\]\.(?:mp3|wav|ogg|flac)$/.test(e.name));
  if(rows.length>=16||rows.reduce((n,e)=>n+regular(path.join(directory,e.name)).size,0)+extra>256*1024*1024)throw fail('联网录音缓存已满，请先在曲库目录整理不再需要的录音');
}
// FFmpeg only receives a local temporary file, never a remote address or a
// downloaded playlist. No model or voice-conversion job is started here.
export async function validateMusicAudio(input,output,row,{admin,runCommand=run}){
  const engine=JSON.parse(fs.readFileSync(path.join(admin,'voice','engine.json'),'utf8').replace(/^\uFEFF/,''));
  if(!path.isAbsolute(engine.engineRoot??''))throw fail('请先配置本机音频引擎');
  const exe=name=>path.join(engine.engineRoot,'runtime',name+(process.platform==='win32'?'.exe':''));
  const opts={windowsHide:true,shell:false,timeout:120000,maxBuffer:1024*1024};
  if(!['mp3','m4a'].includes(row.ext))throw fail('录音格式不受支持');
  const inputFormat=row.ext==='m4a'?'mov':'mp3';
  const {stdout}=await runCommand(exe('ffprobe'),['-v','error','-protocol_whitelist','file','-f',inputFormat,'-show_entries','format=duration:stream=codec_type,sample_rate,channels','-of','json',input],opts);
  const info=JSON.parse(stdout),seconds=Number(info.format?.duration),audio=info.streams?.filter(s=>s.codec_type==='audio');
  if(audio?.length!==1||info.streams.some(s=>!['audio','video'].includes(s.codec_type))||!Number.isFinite(seconds)||Math.abs(seconds-row.duration)>2||seconds<1||Number(audio[0].sample_rate)<22050||
    !Number.isFinite(Number(audio[0].sample_rate))||!Number.isInteger(audio[0].channels)||audio[0].channels<1||audio[0].channels>8)
    throw fail('录音时长或音轨与所选版本不一致，未加入曲库');
  let decoded;
  if(row.ext==='m4a'){
    decoded=await runCommand(exe('ffmpeg'),['-nostdin','-n','-v','error','-xerror','-protocol_whitelist','file','-f',inputFormat,'-i',input,'-map','0:a:0','-vn','-map_metadata','-1','-ac','2','-codec:a','libmp3lame','-b:a','320k','-progress','pipe:1','-nostats',output],opts);
  }else{
    decoded=await runCommand(exe('ffmpeg'),['-nostdin','-v','error','-xerror','-protocol_whitelist','file','-f',inputFormat,'-i',input,'-map','0:a:0','-vn','-progress','pipe:1','-nostats','-f','null','-'],opts);
  }
  const decodedSeconds=Number([...String(decoded.stdout??'').matchAll(/^out_time_us=(\d+)\r?$/gm)].at(-1)?.[1])/1e6;
  if(!Number.isFinite(decodedSeconds)||decodedSeconds<1||Math.abs(decodedSeconds-row.duration)>2)
    throw fail('实际解码长度与所选版本不一致，未加入曲库');
  if(row.ext!=='m4a'){
    fs.copyFileSync(input,output,fs.constants.COPYFILE_EXCL);
  }
  const size=regular(output).size;
  if(size<44||size>maxBytes)throw fail('转换后的录音超过缓存大小限制');
  return {seconds:decodedSeconds,sampleRate:Number(audio[0].sample_rate),channels:row.ext==='m4a'?2:audio[0].channels};
}

export class MusicSources{
  constructor({admin,transport=createMusicTransport({admin}),adapters=sources,validateAudio=validateMusicAudio,accounts=null}={}){
    this.admin=admin;this.transport=transport;this.adapters=adapters;this.validateAudio=validateAudio;this.accounts=accounts;
    this.searches=new Map();this.recent=[];
  }
  async searchView(entry,withArtwork){
    const view=structuredClone(entry.value);
    if(!withArtwork)return view;
    const missing=view.recordings.filter(row=>row.provider==='netease'&&!row.coverUrl);
    if(!missing.length)return view;
    // Share the optional request (including an empty/failing result) until
    // the original search cache expires. The QQ path never waits for it.
    entry.covers??=lookupNetEaseCovers(missing.map(row=>row.id),this.transport).catch(()=>new Map());
    // Song choices should still appear promptly on a slow artwork service.
    // A later search can use the same batch if it finishes after this view.
    let timer;
    try{
      const covers=await Promise.race([entry.covers,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1500);})]);
      for(const row of missing)if(covers?.has(row.id))row.coverUrl=covers.get(row.id);
    }finally{clearTimeout(timer);}
    return view;
  }
  async search(query,{withArtwork=false}={}){
    if(typeof query!=='string'||!query.trim()||query.length>512||/[\p{C}]/u.test(query))throw fail('请输入歌名、歌手或B站视频链接');
    const key=query.trim(),cacheKey=key+'|'+(this.accounts?.revision()??'anonymous'),now=Date.now(),old=this.searches.get(cacheKey);
    if(old&&old.until>now)return this.searchView(old,withArtwork);
    this.recent=this.recent.filter(t=>now-t<3600000);
    if(this.recent.length>=24)throw fail('本小时联网查曲次数已满','limited');
    this.recent.push(now);
    const keys=isBilibiliQuery(key)?['bilibili']:Object.keys(sources);
    const results=await Promise.allSettled(keys.map(async k=>this.adapters[k].search(key,await this.accounts?.transportFor(k,this.transport)??this.transport)));
    const recordings=[],sourceStatus={};
    results.forEach((r,i)=>{
      const provider=keys[i];
      if(r.status==='fulfilled'){
        recordings.push(...r.value);sourceStatus[provider]={status:'ok',note:r.value.length?'搜索到版本，选择后核验音频':'暂未找到匹配版本'};
      }else sourceStatus[provider]={status:'unavailable',note:names[provider]+'暂时无法查询，本地曲库仍可使用'};
    });
    const value={recordings,sourceStatus};
    const concurrent=this.searches.get(cacheKey);
    if(concurrent&&concurrent.until>Date.now())return this.searchView(concurrent,withArtwork);
    if(this.searches.size>=32)this.searches.delete(this.searches.keys().next().value);
    const entry={until:now+5*60000,value};
    this.searches.set(cacheKey,entry);return this.searchView(entry,withArtwork);
  }
  async import(provider,id,{directory,checkDirectory}){
    checked(provider,id);
    if(typeof directory!=='string'||!path.isAbsolute(directory)||typeof checkDirectory!=='function')throw fail('曲库目录无效');
    let directoryIdentity,transport=this.transport;
    const assertDirectory=async()=>{
      transport.assertCurrent?.();
      if((await checkDirectory(directory))===false||path.relative(directory,fs.realpathSync.native(directory))!=='')throw fail('曲库设置已变更');
      const stat=fs.lstatSync(directory,{bigint:true}),key=String(stat.dev)+'/'+String(stat.ino);
      if(!stat.isDirectory()||stat.isSymbolicLink()||(directoryIdentity&&directoryIdentity!==key))throw fail('曲库目录已被替换');
      directoryIdentity=key;
    };
    await assertDirectory();
    if(locks.has(directory))throw fail('曲库正在缓存一首歌，请稍后');
    locks.add(directory);
    let temp,tempIdentity,createdSide,sideIdentity,destination,destinationIdentity,createdDestination=false;
    const removeCreated=(file,owned)=>{
      if(!file||!owned)return;
      try{
        const dir=fs.lstatSync(directory,{bigint:true});
        if(dir.isSymbolicLink()||String(dir.dev)+'/'+String(dir.ino)!==directoryIdentity||fs.realpathSync.native(directory)!==directory)return;
        const stat=fs.lstatSync(file,{bigint:true});
        if(stat.isFile()&&!stat.isSymbolicLink()&&stat.dev===owned.dev&&stat.ino===owned.ino)fs.unlinkSync(file);
      }catch{}
    };
    try{
      const suffix=' [net-'+provider+'-'+sha(provider+':'+id).slice(0,16)+'].mp3';
      const matches=fs.readdirSync(directory).filter(f=>f.endsWith(suffix));
      if(matches.length>1)throw fail('同一音源有重复缓存，请先整理曲库');
      if(matches.length){
        const file=path.join(directory,matches[0]),side=file+'.source.json';
        const content=readRegular(file,maxBytes),saved=JSON.parse(readRegular(side,16384).toString('utf8'));
        if(saved.provider!==provider||saved.sourceId!==id||saved.sha256!==sha(content))throw fail('已有录音来源校验失败');
        await assertDirectory();return {filename:matches[0],cached:true};
      }
      transport=await this.accounts?.transportFor(provider,this.transport)??this.transport;
      const row=await this.adapters[provider].resolve(id,transport);
      if(!row||row.sourceId!==id||(row.provider!=null&&row.provider!==provider)||!['mp3','m4a'].includes(row.ext)||!Number.isFinite(row.duration)||row.duration<1||row.duration>3600||
        (row.expectedBytes!=null&&(!Number.isSafeInteger(row.expectedBytes)||row.expectedBytes<44||row.expectedBytes>maxBytes)))throw fail('平台返回的录音身份无效');
      await assertDirectory();quota(directory,Math.min(maxBytes,row.expectedBytes??maxBytes));
      const bytes=await transport.fetchAudio(row.url,{headers:row.headers??{}});
      if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>maxBytes||(row.expectedBytes!=null&&bytes.length!==row.expectedBytes))throw fail('音频下载不完整，未加入曲库');
      await assertDirectory();
      temp=fs.mkdtempSync(path.join(directory,'.music-'));
      tempIdentity=fs.lstatSync(temp,{bigint:true});
      const input=path.join(temp,'input.'+row.ext),output=path.join(temp,'checked.mp3');
      fs.writeFileSync(input,bytes,{flag:'wx'});
      const audio=await this.validateAudio(input,output,row,{admin:this.admin});
      if(!audio||!Number.isFinite(audio.seconds)||audio.seconds<1||Math.abs(audio.seconds-row.duration)>2)throw fail('实际音频长度与所选版本不一致');
      const content=readRegular(output,maxBytes);
      if(content.length<44)throw fail('校验后的音频无效');
      quota(directory,content.length);await assertDirectory();
      const title=clean(row.title,88),artist=clean(row.artist,70);
      if(!title||!artist)throw fail('音源缺少版本名称');
      const filename=artist+' - '+title+suffix;
      destination=path.join(directory,filename);
      const side=destination+'.source.json';
      const provenance={provider,sourceId:id,title,artist,page:sourcePage(provider,id),
        importedAt:new Date().toISOString(),sha256:sha(content),sourceSha256:sha(bytes),audio,kind:'platform-recording'};
      // No account information or expiring CDN URL is persisted.
      fs.writeFileSync(side,JSON.stringify(provenance,null,2)+'\n',{flag:'wx'});createdSide=side;sideIdentity=fs.lstatSync(side,{bigint:true});
      await assertDirectory();
      // An exclusive link publishes a complete file atomically. Once the
      // temporary link is removed, normal library discovery can see nlink=1.
      fs.linkSync(output,destination);createdDestination=true;destinationIdentity=fs.lstatSync(destination,{bigint:true});
      fs.unlinkSync(output);
      await assertDirectory();
      return {filename,cached:false};
    }catch(error){
      if(createdDestination)removeCreated(destination,destinationIdentity);
      if(createdSide)removeCreated(createdSide,sideIdentity);
      if(error?.code?.startsWith('MUSIC_'))throw error;
      throw fail('录音暂时无法缓存，请稍后重试或使用本地曲库');
    }finally{
      if(temp&&tempIdentity&&path.dirname(temp)===directory&&path.basename(temp).startsWith('.music-')){
        try{
          const stat=fs.lstatSync(temp,{bigint:true});
          if(stat.isDirectory()&&!stat.isSymbolicLink()&&stat.dev===tempIdentity.dev&&stat.ino===tempIdentity.ino&&fs.realpathSync.native(temp)===temp){
            for(const name of ['input.mp3','input.m4a','checked.mp3']){const file=path.join(temp,name);if(fs.existsSync(file))fs.unlinkSync(file);}
            fs.rmdirSync(temp);
          }
        }catch{}
      }
      locks.delete(directory);
    }
  }
}
