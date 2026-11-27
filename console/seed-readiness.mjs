import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {paths} from './paths.mjs';
import {separatorConfig} from './jukebox-worker.mjs';

const run=promisify(execFile), checker=fileURLToPath(new URL('./seed-readiness.py',import.meta.url));
const renderBridge=fileURLToPath(new URL('../scripts/render-song-preview.mjs',import.meta.url));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const exists=file=>typeof file==='string'&&fs.statSync(file,{throwIfNoEntry:false})?.isFile()===true;

async function inspectPython(python,engineRoot,configFile) {
  const {stdout}=await run(python,[checker,configFile],{cwd:engineRoot,windowsHide:true,timeout:15000,maxBuffer:8192,
    env:{...process.env,CUDA_VISIBLE_DEVICES:'-1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',PYTHONUTF8:'1'}});
  const {issues}=JSON.parse(stdout);
  if(!Array.isArray(issues)||issues.some(i=>typeof i!=='string'))throw Error('Invalid check result');
  return issues;
}

function separateReady(admin) {
  try {
    const {engineRoot:root}=separatorConfig(admin);
    const programs=process.platform==='win32'?['ffmpeg.exe','ffprobe.exe']:['ffmpeg','ffprobe'];
    return exists(path.join(root,'tools/uvr5/uvr5_weights/model_bs_roformer_ep_317_sdr_12.9755.ckpt'))&&
      programs.every(name=>exists(path.join(root,'runtime',name)));
  }catch{return false;}
}

export class SeedReadiness {
  constructor({admin=paths.admin,probe=inspectPython}={}) {
    this.admin=admin;this.probe=probe;this.inflight=null;
    this.last={state:'unchecked',checkedAt:null,issues:[]};
  }
  snapshot(){return this.inflight?{...this.last,state:'checking'}:this.last;}
  prepare(){
    if(this.inflight)return this.inflight;
    this.inflight=this.inspect().then(result=>{
      this.last={...result,checkedAt:Date.now()};return this.last;
    }).finally(()=>{this.inflight=null;});
    return this.inflight;
  }
  async inspect(){
    const configFile=path.join(this.admin,'external-engines','seed-vc','singing-private.json');
    let reference=false;
    const separator=separateReady(this.admin),issues=[];
    try{
      const config=read(configFile),base=path.dirname(configFile);
      const engineRoot=config.engineRoot&&path.resolve(base,config.engineRoot);
      const python=config.python&&path.resolve(base,config.python);
      reference=!!config.referenceAudio&&exists(path.resolve(base,config.referenceAudio));
      if(!engineRoot||!exists(path.join(engineRoot,'inference.py')))issues.push('请配置包含 inference.py 的 Seed-VC 安装目录');
      if(!python||!exists(python))issues.push('请配置歌唱专用 Python');
      if(!exists(renderBridge)||!exists(checker))issues.push('请安装控制台随附的歌声桥');
      if(!issues.length){
        try{issues.push(...await this.probe(python,engineRoot,configFile));}
        catch{issues.push('无法运行歌唱专用 Python 检查，请核对解释器和依赖');}
      }
    }catch{issues.push('请按外部音频引擎说明配置 singing-private.json');}
    return {state:issues.length?'unavailable':'ready',reference,separator,issues};
  }
}
