import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {SongError,SongPreviews} from './song-preview.mjs';
import {paths} from './paths.mjs';
import {checkLibraryDirectory,libraryTracks,libraryTrackId} from './jukebox-library.mjs';
import {matchesSongTitle} from '../packages/dsh-social-runtime/song-titles.mjs';
import {separatorConfig,playbackConfig} from './jukebox-worker.mjs';
import {songRange,matchesRange} from './song-length.mjs';
import {searchOpenSongs,searchCatalogueSongs,importOpenSong} from './song-sources.mjs';
import {MusicSources,isBilibiliQuery} from './music-sources.mjs';
import {MusicAccounts} from './music-accounts.mjs';

const defaults={directory:'',qqEnabled:false,onlineEnabled:false};
const clean=s=>s.normalize('NFKC').trim().toLowerCase();
function checkedQuery(value){
  if(typeof value!=='string'||value.length>120||/[\u0000-\u001f\\/]/u.test(value))throw new SongError(400,'请输入歌名或歌手');
  return clean(value);
}
const publicTrack=({id,title,artist,source})=>({id,title,artist,...(source==='user'?{source}:{})});

export class Jukebox{
  constructor({admin=paths.admin,previews=new SongPreviews({admin}),onlineSearch=searchOpenSongs,onlineImport=importOpenSong,catalogueSearch=searchCatalogueSongs,musicSources=new MusicSources({admin,accounts:new MusicAccounts({admin})})}={}){
    this.admin=admin;this.previews=previews;this.onlineSearch=onlineSearch;this.onlineImport=onlineImport;
    this.catalogueSearch=catalogueSearch;
    this.musicSources=musicSources;
    this.file=path.join(admin,'voice','jukebox-settings.json');
  }
  settings(){
    try{
      const c=JSON.parse(fs.readFileSync(this.file,'utf8').replace(/^\uFEFF/,''));
      if(typeof c.directory!=='string'||typeof c.qqEnabled!=='boolean'||typeof c.onlineEnabled!=='boolean')throw Error('Invalid');
      return {directory:c.directory,qqEnabled:c.qqEnabled,onlineEnabled:c.onlineEnabled};
    }catch(e){if(e.code==='ENOENT')return {...defaults};throw new SongError(503,'曲库设置无法读取');}
  }
  snapshot(){return {settings:this.settings(),job:this.previews.current()};}
  configure(c){
    if(!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).some(k=>!Object.hasOwn(defaults,k))||
      typeof c.directory!=='string'||typeof c.qqEnabled!=='boolean'||typeof c.onlineEnabled!=='boolean')
      throw new SongError(400,'曲库设置格式无效');
    const directory=c.directory.trim()?this.checkedDirectory(c.directory.trim()):'';
    if(!directory&&(c.qqEnabled||c.onlineEnabled))throw new SongError(400,'启用曲库前请先设置本机目录');
    const settings={directory,qqEnabled:c.qqEnabled,onlineEnabled:c.onlineEnabled};
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    const tmp=this.file+'.'+crypto.randomUUID()+'.tmp';
    try{fs.writeFileSync(tmp,JSON.stringify(settings,null,2)+'\n',{flag:'wx'});fs.renameSync(tmp,this.file);}
    finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    return {settings};
  }
  checkedDirectory(directory){
    try{return checkLibraryDirectory(directory);}
    catch{throw new SongError(400,'请指定已有的本地音乐目录，不能使用根目录、系统目录或重定向路径。');}
  }
  directory(){
    const c=this.settings();
    if(!c.directory)throw new SongError(400,'请先设置曲库目录');
    return this.checkedDirectory(c.directory);
  }
  requireQQ(){if(!this.settings().qqEnabled)throw new SongError(403,'QQ 点唱未开启');}
  tracks(directory){
    try{return libraryTracks(directory);}
    catch{throw new SongError(400,'曲库目录或音频无法安全读取，请检查路径、格式和数量限制。');}
  }
  async search(query,online=false,artist){
    const needle=checkedQuery(query),author=artist===undefined?'':checkedQuery(artist);
    if(typeof online!=='boolean')throw new SongError(400,'搜索来源设置无效');
    const dir=this.directory();
    if(online){
      if(!this.settings().onlineEnabled)throw new SongError(403,'开放音源搜索未开启');
      if(!needle)throw new SongError(400,'请输入要联网查找的歌名');
      try{return {tracks:await this.onlineSearch([query,artist].filter(Boolean).join(' '),{admin:this.admin})};}
      catch(error){
        if(error.code==='limited')throw new SongError(429,'开放录音查询次数已满，稍后再试');
        throw new SongError(502,error.code==='timeout'?'开放录音查询超时':'开放录音服务暂不可用');
      }
    }
    const tracks=this.tracks(dir).filter(t=>!author||clean(t.artist??'').includes(author))
      .filter(t=>matchesSongTitle(needle,t)||clean(t.title).includes(needle)||clean(t.artist??'').includes(needle));
    tracks.sort((a,b)=>Number(matchesSongTitle(needle,b))-Number(matchesSongTitle(needle,a))||a.title.localeCompare(b.title));
    return {tracks:tracks.slice(0,40).map(publicTrack)};
  }
  async searchPage(query,online=false){
    if(online!==true)return this.search(query,online);
    this.directory();
    if(!this.settings().onlineEnabled)throw new SongError(403,'联网查歌未开启');
    const bili=isBilibiliQuery(query);
    if(bili){if(query.length>512||/[\p{C}]/u.test(query))throw new SongError(400,'视频链接无效');}
    else if(!checkedQuery(query)||query.length>90||/[<>:"]/u.test(query))throw new SongError(400,'请输入有效的歌名或歌手');
    const options={admin:this.admin};
    const [open,catalogue,music]=await Promise.allSettled([
      bili?[]:this.onlineSearch(query,options),bili?[]:this.catalogueSearch(query,options),this.musicSources.search(query,{withArtwork:true})
    ]);
    const status=r=>r.status==='fulfilled'?'ok':
      (['timeout','limited'].includes(r.reason?.code)?r.reason.code:'unavailable');
    return {tracks:open.value??[],catalogue:catalogue.value??[],
      providers:{open:bili?'skipped':status(open),catalogue:bili?'skipped':status(catalogue)},
      ...(music.status==='fulfilled'?music.value:{recordings:[],sourceStatus:Object.fromEntries((bili?['bilibili']:['qq','netease','bilibili']).map(k=>[k,{status:'unavailable',note:music.reason?.code==='limited'?'本小时联网查曲次数已满':'平台音源暂不可用，本地曲库仍可使用'}]))})};
  }
  async searchQQSources(title,artist){
    this.requireQQ();this.directory();
    if(!this.settings().onlineEnabled)throw new SongError(403,'联网查歌未开启');
    const query=[title,artist].filter(Boolean).join(' ');
    if(!checkedQuery(query)||query.length>90||/[<>:"]/u.test(query))throw new SongError(400,'请输入有效的歌名或歌手');
    const [open,music]=await Promise.allSettled([this.onlineSearch(query,{admin:this.admin}),this.musicSources.search(query)]);
    this.requireQQ();
    if(!this.settings().onlineEnabled)throw new SongError(403,'联网查歌未开启');
    const state=r=>r.status==='fulfilled'?'ok':(['timeout','limited'].includes(r.reason?.code)?r.reason.code:'unavailable');
    return {tracks:open.value??[],recordings:music.value?.recordings??[],providers:{open:state(open)},
      sourceStatus:music.value?.sourceStatus??Object.fromEntries(['qq','netease','bilibili'].map(k=>[k,{status:state(music)}]))};
  }
  async importSource(input,origin='console'){
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['provider','id'].includes(k)))throw new SongError(400,'音源选择参数无效');
    const directory=this.directory();
    const checkDirectory=()=>{
      const current=this.settings();
      if(origin==='qq')this.requireQQ();
      if(!current.onlineEnabled)throw new SongError(403,'联网查歌未开启');
      return current.directory===directory&&this.checkedDirectory(current.directory)===directory;
    };
    if(!checkDirectory())throw new SongError(409,'曲库设置已变更');
    let result;
    try{result=await this.musicSources.import(input.provider,input.id,{directory,checkDirectory});}
    catch(error){
      checkDirectory();
      if(error instanceof SongError)throw error;
      if(error.code==='MUSIC_LOGIN_REQUIRED'){
        const message=input.provider==='qq'?'当前点歌渠道暂无法取得这个 QQ 音乐版本的完整音频。可添加已有的本地录音，或手动选择其他版本。':
          '请在声音实验室检查对应平台账号及歌曲权限，或选择其他版本。';
        throw Object.assign(new SongError(403,message),{code:error.code});
      }
      throw Object.assign(new SongError(422,error.code?.startsWith('MUSIC_')?error.message:'音源暂时无法缓存，本地曲库仍可使用'),{code:error.code?.startsWith('MUSIC_')?error.code:'MUSIC_UNAVAILABLE'});
    }
    if(!checkDirectory())throw new SongError(409,'曲库设置已变更');
    const track=this.tracks(directory).find(t=>t.filename===result.filename);
    if(!track)throw new SongError(422,'该录音尚未成为可用的本地音频');
    return {track:publicTrack(track)};
  }
  async import(id,origin){
    const directory=this.directory();
    if(typeof id!=='string'||!/^\d{1,16}$/.test(id))throw new SongError(400,'开放音源编号无效');
    const checkDirectory=()=>{
      const current=this.settings();
      if(origin==='qq')this.requireQQ();
      if(!current.onlineEnabled)throw new SongError(403,'开放音源导入未开启');
      if(current.directory!==directory)return false;
      return this.checkedDirectory(current.directory)===directory;
    };
    if(!checkDirectory())throw new SongError(409,'曲库设置已变更');
    let result;
    try{result=await this.onlineImport(id,{directory,checkDirectory,admin:this.admin});}
    catch(error){if(error instanceof SongError)throw error;throw new SongError(422,'开放录音未通过来源、格式或缓存校验');}
    if(!checkDirectory())throw new SongError(409,'曲库设置已变更');
    const track=this.tracks(directory).find(t=>t.filename===result.filename);
    if(!track)throw new SongError(422,'该音源没有可用的本地音频');
    return {track:publicTrack(track)};
  }
  submit({id,start,seconds,mode,performance='sing',requestId,origin='console'}){
    if(origin==='qq')this.requireQQ();
    if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))throw new SongError(400,'曲目无效');
    if(!['play','sing'].includes(performance))throw new SongError(400,'请选择播放原录音或翻唱');
    const original=performance==='play';
    if(original&&origin!=='console')throw new SongError(403,'原录音仅可在声音实验室播放。');
    let range;
    try{range=songRange({mode:mode===undefined&&original?'full':mode,start,seconds});}catch(error){throw new SongError(400,error.message);}
    if(original)range.performance='play';
    if(requestId){
      const old=this.previews.state(requestId);
      if(old){
        if(old.origin!==origin||old.trackId!==id||!matchesRange(old,range))throw new SongError(409,'点歌请求编号已使用');
        this.previews.current();return {job:this.previews.state(requestId)};
      }
    }
    const directory=this.directory(),track=this.tracks(directory).find(t=>t.id===id);
    if(!track)throw new SongError(404,'曲目已变更或未找到，请重新搜索');
    let engine;
    try{engine=original?playbackConfig(this.admin):separatorConfig(this.admin);}
    catch{throw new SongError(503,original?'原录音播放需要配置本机 FFmpeg 和 FFprobe。':'请先配置本机分轨引擎与 Python');}
    const job=this.previews.startTrack({...(requestId?{id:requestId}:{}),origin,trackId:id,...range},dir=>{
      const file=path.join(directory,track.filename),source='source'+path.extname(track.filename).toLowerCase();
      if(path.dirname(file)!==directory||path.relative(directory,fs.realpathSync.native(file))!==track.filename)
        throw Error('Library file changed');
      const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
      try{
        const before=fs.fstatSync(fd,{bigint:true});
        if(!before.isFile()||before.nlink!==1n||libraryTrackId(directory,track.filename,before)!==id)throw Error('Changed track');
        const bytes=Buffer.alloc(track.size);
        let n=0;while(n<bytes.length){const k=fs.readSync(fd,bytes,n,bytes.length-n,n);if(k===0)throw Error('Short read');n+=k;}
        const after=fs.fstatSync(fd,{bigint:true}),pathStat=fs.lstatSync(file,{bigint:true});
        if(libraryTrackId(directory,track.filename,after)!==id||libraryTrackId(directory,track.filename,pathStat)!==id||
          !pathStat.isFile()||pathStat.nlink!==1n||this.directory()!==directory)throw Error('Library changed');
        fs.writeFileSync(path.join(dir,source),bytes,{flag:'wx'});
      }finally{fs.closeSync(fd);}
      fs.writeFileSync(path.join(dir,'jukebox.json'),JSON.stringify({...engine,source,...range}),{flag:'wx'});
    });
    return {job};
  }
  qqStatus(id){
    this.requireQQ();
    this.previews.current();
    const job=this.previews.state(id);
    if(job?.origin!=='qq'||(job.performance!==undefined&&job.performance!=='sing'))throw new SongError(404,'没有这项 QQ 翻唱');
    return {job};
  }
  qqAudio(id){
    const {job}=this.qqStatus(id);
    if(job.status!=='done')return null;
    if(job.mode==='full'||job.mode==='segment'){
      const mix=this.previews.audio(id,'mix'),file=mix&&path.join(path.dirname(mix),'qq-song.mp3');
      return file&&fs.existsSync(file)?file:null;
    }
    return this.previews.audio(id,'mix');
  }
  playbackAudio(id){
    if(this.previews.state(id)?.origin!=='console')return null;
    return this.previews.audio(id,'original');
  }
}
