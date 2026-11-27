import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readSongWav} from './song-wav.mjs';
import {songRange,FULL_SONG_SECONDS} from './song-length.mjs';

const separator=fileURLToPath(new URL('../scripts/separate-song-clip.py',import.meta.url));
function mediaTool(engineRoot,name){
  return path.join(engineRoot,'runtime',name+(process.platform==='win32'?'.exe':''));
}
export function playbackConfig(admin){
  const {engineRoot}=JSON.parse(fs.readFileSync(path.join(admin,'voice','engine.json'),'utf8').replace(/^\uFEFF/,''));
  if(typeof engineRoot!=='string'||!path.isAbsolute(engineRoot)||
    !['ffmpeg','ffprobe'].every(name=>fs.statSync(mediaTool(engineRoot,name)).isFile()))throw Error('Missing local audio tools');
  return {engineRoot};
}

// This worker consumes only the checked job-local copy. Both tools use a fixed
// demuxer and local-file protocol; no catalogue address or user path is passed.
export function prepareOriginalRecording(dir){
  const spec=JSON.parse(fs.readFileSync(path.join(dir,'jukebox.json'),'utf8'));
  const source=/^source\.(wav|mp3|flac|ogg|oga)$/.exec(spec.source);
  if(!source||!path.isAbsolute(spec.engineRoot))throw Error('Invalid original recording job');
  const {mode,start=0,seconds}=songRange(spec),format=source[1]==='oga'?'ogg':source[1];
  const input=['-protocol_whitelist','file','-f',format,'-i',path.join(dir,spec.source)];
  const execute=(name,args)=>{
    const result=spawnSync(mediaTool(spec.engineRoot,name),args,{shell:false,windowsHide:true,encoding:'utf8',timeout:120_000,maxBuffer:1024*1024});
    if(result.status!==0||result.error)throw Error('Original recording audio processing failed');
    return result.stdout;
  };
  const probe=JSON.parse(execute('ffprobe',['-v','error',...input,'-select_streams','a','-show_entries','format=duration:stream=index','-of','json']));
  const duration=Number(probe.format?.duration);
  if(probe.streams?.length!==1||!Number.isFinite(duration)||duration<=0)throw Error('Invalid original recording duration');
  const tooLong=()=>Object.assign(Error('整首最多 6 分钟，请改点一段。'),{code:'SONG_FULL_TOO_LONG'});
  if(mode==='full'&&duration>FULL_SONG_SECONDS)throw tooLong();
  const wanted=mode==='full'?duration:Math.min(seconds,duration-start);
  if(wanted<1)throw Error('Requested segment is outside the recording');
  const file=path.join(dir,'original.mp3');
  const args=['-nostdin','-n','-v','error','-xerror',...input,'-map','0:a:0','-vn','-sn','-dn','-map_metadata','-1','-map_chapters','-1'];
  if(start)args.push('-ss',String(start));
  // For a full song, decode to EOF; bound a misleading header without quietly
  // serving the first six minutes as a complete recording.
  args.push('-t',String(mode==='full'?FULL_SONG_SECONDS+1:seconds),'-ar','44100','-ac','2','-codec:a','libmp3lame','-b:a','128k','-progress','pipe:1','-nostats',file);
  const progress=execute('ffmpeg',args);
  const measured=Number([...progress.matchAll(/^out_time_us=(\d+)\r?$/gm)].at(-1)?.[1])/1e6;
  if(mode==='full'&&measured>FULL_SONG_SECONDS+0.06)throw tooLong();
  const size=fs.statSync(file).size;
  if(!Number.isFinite(measured)||measured<0.9||Math.abs(measured-wanted)>Math.min(2,Math.max(.15,wanted*.015))||size<512||size>6_400_000)
    throw Error('Original recording output incomplete');
  return {start,seconds:Math.min(wanted,measured)};
}
export function separatorConfig(admin){
  const engine=JSON.parse(fs.readFileSync(path.join(admin,'voice','engine.json'),'utf8').replace(/^\uFEFF/,''));
  if(!path.isAbsolute(engine.python)||!path.isAbsolute(engine.engineRoot)||
    !fs.statSync(engine.python).isFile()||!fs.statSync(separator).isFile()||
    !fs.statSync(path.join(engine.engineRoot,'tools','uvr5','bsroformer.py')).isFile())
    throw Error('Missing separator');
  return {python:engine.python,engineRoot:engine.engineRoot};
}
export function prepareJukeboxClip(dir){
  const spec=JSON.parse(fs.readFileSync(path.join(dir,'jukebox.json'),'utf8'));
  const {engineRoot,python,source}=spec;
  const {mode,seconds=FULL_SONG_SECONDS,start}=songRange(spec);
  if(!/^source\.(wav|mp3|flac|ogg|oga)$/.test(source))throw Error('Bad source');
  const p=spawnSync(python,[separator,engineRoot,path.join(dir,source),dir,String(seconds),String(start??'auto'),mode],{
    cwd:engineRoot,windowsHide:true,shell:false,timeout:Math.max(20,Math.ceil(seconds/3))*60_000,stdio:['ignore','inherit','inherit'],
    env:{...process.env,CUDA_VISIBLE_DEVICES:'-1',OMP_NUM_THREADS:'3',MKL_NUM_THREADS:'3',HF_HUB_OFFLINE:'1',PYTHONUTF8:'1'}
  });
  if(!p.error&&p.status===4&&mode==='full')throw Object.assign(new Error('整首最多 6 分钟，请改点一段。'),{code:'SONG_FULL_TOO_LONG'});
  if(p.error||p.status!==0)throw Object.assign(new Error('曲库音频分轨失败，请检查人声、时段与本机分轨引擎。'),{code:'JUKEBOX_SEPARATION'});
  const bounds=mode==='clip'?{}:{librarySeconds:seconds};
  const a=readSongWav(fs.readFileSync(path.join(dir,'guide.wav')),bounds);
  const b=readSongWav(fs.readFileSync(path.join(dir,'backing.wav')),bounds);
  if(a.seconds<1||a.seconds>seconds+.001||Math.abs(b.seconds-a.seconds)>.03)throw Error('Bad separated clip');
  const selected=JSON.parse(fs.readFileSync(path.join(dir,'selection.json'),'utf8'));
  if(!Number.isFinite(selected.start)||selected.start<0||(mode==='full'&&selected.start!==0)||
      !Number.isFinite(selected.seconds)||Math.abs(a.seconds-selected.seconds)>.001)throw Error('Bad recording selection');
  return {start:selected.start,seconds:selected.seconds};
}

export function encodeQQSong(dir){
  const {engineRoot}=JSON.parse(fs.readFileSync(path.join(dir,'jukebox.json'),'utf8'));
  const executable=path.join(engineRoot,'runtime',process.platform==='win32'?'ffmpeg.exe':'ffmpeg');
  const outfile=path.join(dir,'qq-song.mp3');
  const p=spawnSync(executable,['-nostdin','-n','-v','error','-protocol_whitelist','file','-f','wav','-i',path.join(dir,'mix.wav'),
    '-map','0:a:0','-vn','-map_metadata','-1','-codec:a','libmp3lame','-b:a','128k',outfile],
    {shell:false,windowsHide:true,timeout:120000,stdio:['ignore','inherit','inherit']});
  if(p.error||p.status!==0||!fs.existsSync(outfile)||fs.statSync(outfile).size<512||fs.statSync(outfile).size>6_200_000)
    throw Error('QQ song encoding failed');
}
