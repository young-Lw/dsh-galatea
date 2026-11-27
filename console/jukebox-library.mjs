import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const extensions=new Set(['.wav','.mp3','.flac','.ogg','.oga']);
const audioLimit=2000,entryLimit=10000,maxBytes=128*1024*1024;
function inside(parent,p){
  const rel=path.relative(parent,p);
  return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));
}
export function checkLibraryDirectory(input){
  if(typeof input!=='string'||!input||input!==input.trim()||!path.isAbsolute(input)||
     /^[\\/]{2}/.test(input)||/[\p{C}<>|?"*]/u.test(input)||
     input.split(/[\\/]/).some(s=>s==='.'||s==='..'))throw Error('请选择一个绝对路径的本地音乐文件夹');
  const p=path.resolve(input),root=path.parse(p).root;
  if(process.platform==='win32'&&(!/^[a-z]:[\\/]/i.test(input)||input.slice(2).includes(':')))throw Error('曲库仅接受本机磁盘目录');
  const home=path.resolve(os.homedir());
  if(p===root||[home,path.dirname(home),path.resolve(os.tmpdir())].some(d=>path.relative(d,p)===''))
    throw Error('请选择专门存放音乐的子目录');
  const system=process.platform==='win32'?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.ProgramData]:['/proc','/sys','/dev','/etc'];
  if(system.filter(Boolean).some(d=>inside(path.resolve(d),p)))throw Error('系统目录不能用作曲库');
  let current=root;
  for(const name of p.slice(root.length).split(path.sep)){
    current=path.join(current,name);
    const st=fs.lstatSync(current);
    if(st.isSymbolicLink()||!st.isDirectory())throw Error('曲库路径不能经过链接或非目录');
  }
  const real=fs.realpathSync.native(p);
  if(path.relative(p,real)!=='')throw Error('曲库目录已重定向');
  return real;
}
export function audioHeader(ext,b,size){
  if(ext==='.wav')return b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE'&&b.readUInt32LE(4)===size-8;
  if(ext==='.flac')return b.toString('ascii',0,4)==='fLaC';
  if(ext==='.ogg'||ext==='.oga')return b.toString('ascii',0,4)==='OggS'&&b[4]===0;
  if(b.toString('ascii',0,3)!=='ID3')return b[0]===0xff&&(b[1]&0xe0)===0xe0;
  const length=b.subarray(6,10);
  return b[3]>=2&&b[3]<=4&&length.every(x=>x<128)&&
    14+length.reduce((total,x)=>total*128+x,0)<=size;
}
function fileIdentity(st){return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].map(String).join('/');}
export function libraryTrackId(directory,filename,statBigInt){
  return crypto.createHash('sha256').update(JSON.stringify([directory,filename,fileIdentity(statBigInt)])).digest('hex');
}
function readTrack(dir,filename,ext){
  const file=path.join(dir,filename),st=fs.lstatSync(file,{bigint:true});
  if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n||st.size<44n||st.size>BigInt(maxBytes))return;
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  let valid;
  try{
    const held=fs.fstatSync(fd,{bigint:true}),b=Buffer.alloc(12);
    valid=fileIdentity(st)===fileIdentity(held)&&fs.readSync(fd,b,0,b.length,0)===b.length&&audioHeader(ext,b,Number(held.size));
    if(valid)valid=fileIdentity(held)===fileIdentity(fs.lstatSync(file,{bigint:true}));
  }finally{fs.closeSync(fd);}
  if(!valid)return;
  const stem=path.basename(filename,path.extname(filename)).replace(/ \[(?:wm-\d+|mine|net-(?:qq|netease|bilibili)-[a-f0-9]{16})\]$/,'').trim();
  const separator=stem.indexOf(' - ');
  const artist=separator>=0?stem.slice(0,separator).trim():'',title=(separator>=0?stem.slice(separator+3):stem).trim();
  if(!title||title.length>100||artist.length>100||[title,artist].some(s=>/[\p{C}<>:"/\\]/u.test(s)))return;
  const id=libraryTrackId(dir,filename,st);
  return {id,title,artist,filename,size:Number(st.size),mtimeMs:Number(st.mtimeNs)/1e6,
    ...(/ \[mine\]\.[^.]+$/.test(filename)?{source:'user'}:{})};
}
export function libraryTracks(directory){
  const dir=checkLibraryDirectory(directory),before=fs.statSync(dir,{bigint:true});
  const handle=fs.opendirSync(dir),rows=[];
  let entries=0,audio=0;
  try{
    for(let entry;(entry=handle.readSync());){
      if(++entries>entryLimit)throw Error('曲库目录条目过多，请选择较小的音乐文件夹');
      const ext=path.extname(entry.name).toLowerCase();
      if(!entry.isFile()||entry.name.startsWith('.')||!extensions.has(ext)||/[\p{C}\\/:]/u.test(entry.name))continue;
      if(++audio>audioLimit)throw Error('曲库最多收录 2000 个顶层音频');
      let row;
      try{row=readTrack(dir,entry.name,ext);}
      catch(err){if(!['ENOENT','EACCES','EPERM','EBUSY','ELOOP','EISDIR'].includes(err.code))throw err;}
      if(row)rows.push(row);
    }
  }finally{handle.closeSync();}
  const after=fs.statSync(checkLibraryDirectory(dir),{bigint:true});
  if(before.dev!==after.dev||before.ino!==after.ino)throw Error('曲库目录在扫描时发生变更');
  return rows.sort((a,b)=>a.title.localeCompare(b.title,'zh')||a.artist.localeCompare(b.artist,'zh')||a.filename.localeCompare(b.filename,'zh'));
}
