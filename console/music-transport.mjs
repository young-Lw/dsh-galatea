import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('./music-source-fetch.py',import.meta.url));
const apiLimit=2*1024*1024,audioLimit=32*1024*1024;
const failure=code=>Object.assign(new Error(code==='timeout'?'音乐来源响应超时':code==='limited'?'音乐来源请求过于频繁':'音乐来源当前不可用'),{code});
function pythonFor(admin){
  if(typeof admin==='string'&&path.isAbsolute(admin)){
    try{
      const config=JSON.parse(fs.readFileSync(path.join(admin,'voice','engine.json'),'utf8').replace(/^\uFEFF/,''));
      if(typeof config.python==='string'&&path.isAbsolute(config.python)&&fs.statSync(config.python).isFile())return config.python;
    }catch{}
  }
  return process.platform==='win32'?'python.exe':'python3';
}
export function createMusicTransport({admin,execute=execFile}={}){
  const python=pythonFor(admin);
  const request=(kind,url,{method='GET',body,headers={}}={})=>new Promise((resolve,reject)=>{
    if(typeof url!=='string'||url.length>8192||!['GET','POST'].includes(method)||
      (body!==undefined&&(typeof body!=='string'||Buffer.byteLength(body)>16384))||
      !headers||typeof headers!=='object'||Array.isArray(headers))return reject(failure('unavailable'));
    let input;
    try{input=JSON.stringify({kind,url,method,...(body===undefined?{}:{body}),headers});}catch{return reject(failure('unavailable'));}
    if(Buffer.byteLength(input)>32768)return reject(failure('unavailable'));
    const maxBuffer=kind==='audio'?audioLimit:apiLimit;
    let child;
    try{
      child=execute(python,[script],{encoding:'buffer',windowsHide:true,shell:false,timeout:kind==='audio'?55000:28000,maxBuffer},(error,stdout)=>{
        if(error)return reject(failure(error.code===75?'limited':error.code===74||error.killed?'timeout':'unavailable'));
        const result=Buffer.isBuffer(stdout)?stdout:Buffer.from(stdout??'');
        if(!result.length||result.length>maxBuffer)return reject(failure('unavailable'));
        resolve(result);
      });
      child.stdin.on('error',()=>{}); // Process errors are reported by the callback.
      child.stdin.end(input);
    }catch{child?.kill();reject(failure('unavailable'));}
  });
  return {
    async requestJson(url,options){
      const bytes=await request('api',url,options);
      try{return JSON.parse(bytes.toString('utf8'));}catch{throw failure('unavailable');}
    },
    fetchAudio(url,options){return request('audio',url,options);},
  };
}
