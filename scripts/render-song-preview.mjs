// Administrator CLI. Never registered as a chat tool.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {wavDuration} from '../packages/dsh-social-runtime/voice.mjs';
import {FULL_SONG_SECONDS,SECTION_SECONDS} from '../console/song-length.mjs';

const [configFile,guideFile,resultDir]=process.argv.slice(2);
if (process.argv.length!==5) throw Error('Usage: node render-song-preview.mjs <private config.json> <guide.wav> <new output directory>');
const config=JSON.parse(fs.readFileSync(configFile,'utf8').replace(/^\uFEFF/,''));
const base=path.dirname(path.resolve(configFile));
const localPath=key=>{
  if (typeof config[key]!=='string'||!config[key].trim()) throw Error('Set '+key+' in the private config');
  return fs.realpathSync(path.resolve(base,config[key]));
};
function checkAudio(file,maxSeconds) {
  const stat=fs.statSync(file);
  const byteLimit=Math.max(24*1024*1024,maxSeconds*48000*2*4+65536);
  if (!stat.isFile()||stat.size>byteLimit) throw Error('Expected a bounded local WAV file');
  const seconds=wavDuration(fs.readFileSync(file));
  if (!Number.isFinite(seconds)||seconds<1||seconds>maxSeconds) throw Error('Audio duration exceeds the preview range: '+seconds);
  return seconds;
}
const root=localPath('engineRoot'), python=localPath('python'),reference=localPath('referenceAudio');
const inference=fs.realpathSync(path.join(root,'inference.py'));
const guide=fs.realpathSync(guideFile), out=path.resolve(resultDir);
const guideLimit=config.libraryMode==='full'?FULL_SONG_SECONDS:config.libraryMode==='segment'?SECTION_SECONDS:30;
const guideSeconds=checkAudio(guide,guideLimit);
checkAudio(reference,30);
if(typeof config.fp16!=='boolean') throw Error('Set fp16 to a boolean for this device');
// These only tune the conversion model. Melody, timing and pitch stay with the guide.
function conversionNumber(key,fallback,min,max,integer=false) {
  const value=config[key]===undefined?fallback:config[key];
  if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||(integer&&!Number.isInteger(value))) {
    throw Error(key+' must be '+(integer?'an integer':'a number')+' from '+min+' to '+max);
  }
  return value;
}
const diffusionSteps=conversionNumber('diffusionSteps',30,20,50,true);
const inferenceCfgRate=conversionNumber('inferenceCfgRate',0.7,0.3,1);
const args=[inference,'--source',guide,'--target',reference,'--output',out,'--f0-condition','True',
  '--auto-f0-adjust','False','--semi-tone-shift','0','--length-adjust','1','--diffusion-steps',String(diffusionSteps),
  '--inference-cfg-rate',String(inferenceCfgRate),
  '--fp16',config.fp16?'True':'False'];
if(config.checkpoint||config.modelConfig) args.push('--checkpoint',localPath('checkpoint'),'--config',localPath('modelConfig'));
fs.mkdirSync(out); // Never reuse a previous render on failure.
const result=spawnSync(python,args,{cwd:root,windowsHide:true,stdio:['ignore','inherit','inherit'],
  shell:false,timeout:Math.max(15,Math.ceil(guideSeconds/2))*60_000,env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'}});
if(result.error) throw result.error;
if(result.status!==0)throw Error('Seed-VC failed; keep its diagnostics and use a new output directory for another attempt.');
const files=fs.readdirSync(out,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.wav'));
if(files.length!==1)throw Error('Expected exactly one newly generated vocal');
const output=path.join(out,files[0].name);
const seconds=checkAudio(output,guideLimit+2);
if(Math.abs(seconds-guideSeconds)>1)throw Error('Vocal length differs from the guide by over a second');
console.log(JSON.stringify({output,seconds,guideSeconds,diffusionSteps,inferenceCfgRate}));
