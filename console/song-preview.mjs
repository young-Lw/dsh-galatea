import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {paths} from './paths.mjs';
import {mixSong,readSongWav,uploadWav} from './song-wav.mjs';
import {prepareJukeboxClip,encodeQQSong,prepareOriginalRecording} from './jukebox-worker.mjs';
import {FULL_SONG_SECONDS,SECTION_SECONDS,matchesRange} from './song-length.mjs';

const self=fileURLToPath(import.meta.url);
const bridge=path.resolve(path.dirname(self),'../scripts/render-song-preview.mjs');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const running=status=>status==='rendering'||status==='mixing';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function save(file,value){
  const tmp=file+'.'+crypto.randomUUID()+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(value),{flag:'wx'});fs.renameSync(tmp,file);}
  finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export class SongError extends Error{
  constructor(status,message){super(message);this.status=status;}
}
function removeUploads(dir){
  for(const name of ['guide.wav','reference.wav','backing.wav','engine.json','jukebox.json','source.mp3','source.flac','source.wav','source.ogg','source.oga']){
    try{fs.unlinkSync(path.join(dir,name));}catch(error){if(error.code!=='ENOENT')throw error;}
  }
}
function configuration(file){
  const c=read(file);
  const absolute=key=>{
    if(typeof c[key]!=='string'||!c[key])throw Error('Missing engine configuration');
    return path.resolve(path.dirname(file),c[key]);
  };
  const config={engineRoot:absolute('engineRoot'),python:absolute('python'),fp16:false};
  for(const [key,min,max,integer] of [['diffusionSteps',20,50,true],['inferenceCfgRate',.3,1,false],['mixBackingDb',-18,-6,false]]){
    if(c[key]===undefined)continue;
    if(typeof c[key]!=='number'||!Number.isFinite(c[key])||c[key]<min||c[key]>max||integer&&!Number.isInteger(c[key]))throw Error('Invalid engine parameter: '+key);
    config[key]=c[key];
  }
  if(!fs.statSync(config.python).isFile()||!fs.statSync(path.join(config.engineRoot,'inference.py')).isFile()||
    !fs.statSync(bridge).isFile())throw Error('Missing engine');
  if(c.referenceAudio)config.referenceAudio=absolute('referenceAudio');
  if(c.checkpoint||c.modelConfig){
    config.checkpoint=absolute('checkpoint');config.modelConfig=absolute('modelConfig');
  }
  return config;
}

// One detached worker owns the job after submission. It survives a console
// restart. Durable state is also the source of truth for refresh and playback.
export class SongPreviews{
  constructor({admin=paths.admin,launch=launchWorker}={}){
    this.root=path.join(admin,'voice','console-song-previews');
    this.configFile=path.join(admin,'external-engines','seed-vc','singing-private.json');
    this.launch=launch;
  }
  current(){
    const file=path.join(this.root,'current.json');
    if(!fs.existsSync(file))return null;
    const {id}=read(file);
    if(!uuid.test(id))throw Error('Invalid preview pointer');
    const dir=path.join(this.root,id),state=read(path.join(dir,'state.json'));
    if(state.id!==id)throw Error('Invalid preview state');
    if(running(state.status)&&Date.now()-state.startedAt>60_000){
      let alive=false;
      for(const name of ['worker.json','launched.json']){
        const pidFile=path.join(dir,name);
        if(!fs.existsSync(pidFile))continue;
        const pid=read(pidFile).pid;
        if(Number.isInteger(pid)&&pid>0){
          try{process.kill(pid,0);alive=true;}catch(error){alive=error.code==='EPERM';}
        }
        if(alive)break;
      }
      if(!alive){
        // The worker may have completed while its pid was being checked.
        const latest=read(path.join(dir,'state.json'));
        if(!running(latest.status))return latest;
        return fail(dir,latest,latest.performance==='play'?'上次原录音播放准备中断，请重新选择。':'上次歌声任务中断，请重新生成。');
      }
    }
    return state;
  }
  snapshot(){
    let available=true;
    try{configuration(this.configFile);}catch{available=false;}
    return {available,job:this.current()};
  }
  start(input){
    const previous=this.current();
    if(previous&&running(previous.status))throw new SongError(409,'已有一段歌声正在生成');
    let config;
    try{config=configuration(this.configFile);}
    catch{throw new SongError(503,'请先安装 Seed-VC 并配置本机歌声引擎');}
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['guide','reference','backing'].includes(k)))
      throw new SongError(400,'歌声试听仅接受上传的音频');
    let guide,reference,backing;
    try{
      guide=uploadWav(input.guide,30);
      if(Object.hasOwn(input,'reference'))reference=uploadWav(input.reference,30);
      if(Object.hasOwn(input,'backing'))backing=uploadWav(input.backing,32);
      if(backing&&Math.abs(backing.seconds-guide.seconds)>1)throw Error('伴奏与导唱时长需相差一秒以内');
    }catch(error){throw new SongError(400,error.message);}
    if(!reference&&(!config.referenceAudio||!fs.existsSync(config.referenceAudio)))
      throw new SongError(400,'请选择参考音频，或配置默认歌声参考');
    return this.enqueue(previous,config,{},dir=>{
      fs.writeFileSync(path.join(dir,'guide.wav'),guide.bytes,{flag:'wx'});
      if(reference){
        config.referenceAudio=path.join(dir,'reference.wav');
        fs.writeFileSync(config.referenceAudio,reference.bytes,{flag:'wx'});
      }
      if(backing)fs.writeFileSync(path.join(dir,'backing.wav'),backing.bytes,{flag:'wx'});
    });
  }
  state(id){
    if(typeof id!=='string'||!uuid.test(id))return null;
    const file=path.join(this.root,id,'state.json');
    return fs.existsSync(file)?read(file):null;
  }
  startTrack(binding,prepare){
    const previous=this.current();
    if(binding.id){
      if(!uuid.test(binding.id))throw new SongError(400,'请求编号无效');
      const seen=this.state(binding.id);
      if(seen){
        if(seen.origin!==binding.origin||seen.trackId!==binding.trackId||!matchesRange(seen,binding))throw new SongError(409,'此请求编号已使用');
        return seen;
      }
    }
    if(previous&&running(previous.status))throw new SongError(409,'已有音频任务正在处理，请稍后再试');
    if(binding.performance==='play')return this.enqueue(previous,null,binding,prepare);
    let config;
    try{
      config=configuration(this.configFile);
      if(!fs.statSync(config.referenceAudio).isFile())throw Error('Missing reference');
    }catch{throw new SongError(503,'请先配置 Seed-VC 及默认歌声参考');}
    if(binding.mode==='full'||binding.mode==='segment')config.libraryMode=binding.mode;
    return this.enqueue(previous,config,binding,prepare);
  }
  enqueue(previous,config,binding,prepare){
    fs.mkdirSync(this.root,{recursive:true});
    const id=binding.id??crypto.randomUUID(),dir=path.join(this.root,id);
    fs.mkdirSync(dir);
    const state={...binding,id,status:'rendering',startedAt:Date.now()};
    let launched=false;
    try{
      prepare(dir);
      if(config)save(path.join(dir,'engine.json'),config);
      save(path.join(dir,'state.json'),state);
      save(path.join(this.root,'current.json'),{id});
      const pid=this.launch(dir);
      launched=true;
      save(path.join(dir,'worker.json'),{pid});
    }catch(error){
      // Do not free an active slot if the worker was successfully launched.
      if(!launched)fail(dir,state,'歌声任务未能启动，请检查管理目录与引擎。');
      throw new SongError(500,'歌声任务未能正常启动，请刷新查看状态');
    }
    // Completion/status remain valid even if a previous preview file is locked.
    try{this.prune(id,previous);}catch{console.warn('旧的歌声试听将在下次生成时清理。');}
    return state;
  }
  prune(current,previous){
    // Keep the most recent successful render when a new render is in progress.
    const dirs=fs.readdirSync(this.root,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.isSymbolicLink()&&uuid.test(e.name)&&e.name!==current);
    const history=dirs.flatMap(e=>{
      const dir=path.join(this.root,e.name),statePath=path.join(dir,'state.json');
      return fs.existsSync(statePath)?[{dir,state:read(statePath)}]:[];
    });
    const keep=previous?.status==='done'?previous.id:history.filter(j=>j.state.status==='done').sort((a,b)=>b.state.startedAt-a.state.startedAt)[0]?.state.id;
    for(const {dir,state} of history)if(state.id!==keep&&!running(state.status)&&
      !(state.origin==='qq'&&Date.now()-state.startedAt<24*60*60*1000)){
      if(fs.realpathSync(dir)===path.join(fs.realpathSync(this.root),path.basename(dir)))
        fs.rmSync(dir,{recursive:true,force:true});
    }
  }
  audio(id,kind){
    if(!uuid.test(id)||!['vocal','mix','original'].includes(kind))return null;
    const dir=path.join(this.root,id),file=path.join(dir,kind+(kind==='original'?'.mp3':'.wav'));
    if(!fs.existsSync(file))return null;
    const state=read(path.join(dir,'state.json'));
    if(state.id!==id||state.status!=='done'||(kind==='original')!==(state.performance==='play'))return null;
    if(kind==='original'&&state.origin!=='console')return null;
    const stat=fs.lstatSync(file);
    return stat.isFile()&&stat.nlink===1&&path.relative(fs.realpathSync.native(this.root),fs.realpathSync.native(file))===path.join(id,path.basename(file))?file:null;
  }
}
function fail(dir,state,message){
  const failed={...state,status:'failed',error:message,finishedAt:Date.now()};
  save(path.join(dir,'state.json'),failed);
  if(state.performance==='play')fs.rmSync(path.join(dir,'original.mp3'),{force:true});
  removeUploads(dir);
  return failed;
}
function launchWorker(dir){
  const log=fs.openSync(path.join(dir,'render.log'),'a');
  try{
    const child=spawn(process.execPath,[self,'--worker',dir],{windowsHide:true,detached:true,shell:false,
      stdio:['ignore',log,log],env:{...process.env,CUDA_VISIBLE_DEVICES:'-1',OMP_NUM_THREADS:'4',MKL_NUM_THREADS:'4'}});
    child.once('error',()=>fail(dir,read(path.join(dir,'state.json')),'本机歌声工作进程未能启动'));
    child.unref();
    if(!child.pid)throw Error('Worker failed');
    return child.pid;
  }finally{fs.closeSync(log);}
}
export function work(dir,render=renderBridge,prepareOriginal=prepareOriginalRecording){
  const statePath=path.join(dir,'state.json'),state=read(statePath);
  try{
    save(path.join(dir,'launched.json'),{pid:process.pid});
    if(state.id!==path.basename(dir)||!uuid.test(state.id)||state.status!=='rendering')throw Error('Invalid job');
    if(state.performance==='play'&&state.origin!=='console'){
      fail(dir,state,'此旧任务已停止。可在声音实验室重新选择并播放原录音。');
      return;
    }
    if(state.trackId&&state.performance==='play'){
      const selection=prepareOriginal(dir);
      removeUploads(dir);
      save(statePath,{...state,selection,playbackUrl:'/api/jukebox-playback/'+state.id+'/original.mp3',status:'done',finishedAt:Date.now()});
      return;
    }
    if(state.trackId){
      save(statePath,{...state,stage:'separating'});
      state.selection=prepareJukeboxClip(dir);
      save(statePath,state);
    }
    const extended=state.trackId&&(state.mode==='full'||state.mode==='segment');
    const librarySeconds=extended?(state.mode==='full'?FULL_SONG_SECONDS:SECTION_SECONDS)+2:undefined;
    const generated=render(dir),vocal=fs.readFileSync(generated);
    readSongWav(vocal,{generated:true,librarySeconds});
    fs.renameSync(generated,path.join(dir,'vocal.wav'));
    const urls={vocalUrl:'/api/song-preview/'+state.id+'/vocal.wav'};
    const backing=path.join(dir,'backing.wav');
    if(fs.existsSync(backing)){
      save(statePath,{...state,status:'mixing'});
      const engine=read(path.join(dir,'engine.json'));
      fs.writeFileSync(path.join(dir,'mix.wav'),mixSong(vocal,fs.readFileSync(backing),librarySeconds,{mixBackingDb:engine.mixBackingDb}),{flag:'wx'});
      urls.mixUrl='/api/song-preview/'+state.id+'/mix.wav';
      if(extended&&state.origin==='qq')encodeQQSong(dir);
    }
    removeUploads(dir);
    save(statePath,{...state,...urls,status:'done',finishedAt:Date.now()});
  }catch(error){
    console.error(error.message);
    if(error.code==='SONG_FULL_TOO_LONG')fail(dir,{...state,errorCode:'SONG_FULL_TOO_LONG'},error.message);
    else fail(dir,state,state.performance==='play'?'原录音未能读取或时段无效，请检查文件、开始位置与时长。':
      error.code==='JUKEBOX_SEPARATION'?error.message:'生成未完成，请检查本机歌声引擎、权重和音频格式。');
  }
}
function renderBridge(dir){
  const out=path.join(dir,'output');
  const p=spawnSync(process.execPath,[bridge,path.join(dir,'engine.json'),path.join(dir,'guide.wav'),out],
    {windowsHide:true,stdio:['ignore','inherit','inherit'],shell:false});
  if(p.error||p.status!==0)throw Error('Seed-VC bridge failed');
  const files=fs.readdirSync(out,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.wav'));
  if(files.length!==1)throw Error('Missing vocal');
  return path.join(out,files[0].name);
}
if(process.argv[1]&&path.resolve(process.argv[1])===self&&process.argv[2]==='--worker')work(path.resolve(process.argv[3]));
