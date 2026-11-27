import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {SongError} from './song-preview.mjs';
import {audioHeader} from './jukebox-library.mjs';

// This route is available only to the console. QQ receives opaque local track IDs.
const limit=32*1024*1024;
const extensions=new Map([['audio/mpeg','.mp3'],['audio/wav','.wav']]);
const uploading=new Set();
function readLabel(header,required){
  let value;
  try{value=decodeURIComponent(header??'').normalize('NFC').trim();}
  catch{throw new SongError(400,'歌名或歌手编码无效');}
  if((required&&!value)||value.length>92||/[<>:"/\\|?*\p{C}]/u.test(value)||/[. ]$/.test(value)||
     /^\.|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value))
    throw new SongError(400,'请使用可保存为文件名的歌名和歌手');
  return value;
}
function verifiableAudio(bytes,ext){
  if(bytes.length<44||!audioHeader(ext,bytes.subarray(0,12),bytes.length))return false;
  if(ext==='.wav'){
    let format=false;
    for(let offset=12;offset+8<=bytes.length;){
      const size=bytes.readUInt32LE(offset+4),end=offset+8+size;
      if(end>bytes.length)return false;
      const tag=bytes.toString('ascii',offset,offset+4);
      if(tag==='fmt '&&size>=16)format=bytes.readUInt16LE(offset+10)>0&&bytes.readUInt32LE(offset+12)>0;
      if(tag==='data'&&format&&size>0)return true;
      offset=end+(size%2);
    }
    return false;
  }
  // ID3 metadata alone is not an MP3 recording.
  let offset=0;
  if(bytes.toString('ascii',0,3)==='ID3'){
    offset=10+bytes.subarray(6,10).reduce((size,part)=>size*128+part,0);
    if(bytes[3]===4&&(bytes[5]&16))offset+=10;
  }
  return offset+4<bytes.length&&bytes[offset]===255&&(bytes[offset+1]&224)===224&&
    ((bytes[offset+1]>>3)&3)!==1&&((bytes[offset+1]>>1)&3)===1&&
    (bytes[offset+2]>>4)!==15&&((bytes[offset+2]>>2)&3)!==3;
}
export async function uploadRecording(jukebox,req){
  const directory=jukebox.directory(),identity=fs.statSync(directory,{bigint:true});
  const title=readLabel(req.headers['x-song-title'],true),artist=readLabel(req.headers['x-song-artist'],false);
  if(artist.includes(' - ')||(!artist&&title.includes(' - ')))throw new SongError(400,'请把歌手和歌名分开填写');
  const ext=extensions.get(req.headers['content-type']);
  if(!ext)throw new SongError(415,'请选择普通 MP3 或 WAV 音频');
  const declared=Number(req.headers['content-length']);
  if(declared>limit)throw new SongError(413,'页面添加上限为 32 MiB；较大的文件可直接放进曲库目录');
  if(uploading.has(directory))throw new SongError(409,'已有录音正在添加，请稍后再试');
  uploading.add(directory);
  try{
    let length=0;
    const chunks=[];
    for await(const chunk of req){
      length+=chunk.length;
      if(length>limit)throw new SongError(413,'录音超过页面添加上限 32 MiB');
      chunks.push(chunk);
    }
    const bytes=Buffer.concat(chunks,length);
    if(!verifiableAudio(bytes,ext))throw new SongError(415,'文件内容与所选 MP3 或 WAV 格式不符');
    if(jukebox.directory()!==directory)throw new SongError(409,'曲库目录已变更，请重新选择');
    const current=fs.statSync(directory,{bigint:true});
    if(identity.dev!==current.dev||identity.ino!==current.ino)throw new SongError(409,'曲库目录已变更，请重新选择');
    // Check capacity before the exclusive create and read back via the same scanner as QQ.
    const tracks=jukebox.tracks(directory);
    if(tracks.length>=2000)throw new SongError(409,'曲库已达曲目上限');
    const filename=(artist?artist+' - ':'')+title+' [mine]'+ext,file=path.join(directory,filename);
    const temp=path.join(directory,'.user-'+randomUUID()+'.part');
    let created,ownsTemp=false;
    try{
      const fd=fs.openSync(temp,'wx');
      ownsTemp=true;
      try{fs.writeFileSync(fd,bytes);}finally{fs.closeSync(fd);}
      try{fs.linkSync(temp,file);}
      catch(e){
        if(!['ENOTSUP','EOPNOTSUPP','EPERM'].includes(e.code))throw e;
        fs.copyFileSync(temp,file,fs.constants.COPYFILE_EXCL);
      }
      created=fs.lstatSync(file,{bigint:true});
      fs.unlinkSync(temp);
      ownsTemp=false;
      const result=jukebox.tracks(directory).find(t=>t.filename===filename);
      if(!result)throw new SongError(422,'已接收的录音无法加入曲库');
      return {track:{id:result.id,title:result.title,artist:result.artist,source:'user'}};
    }catch(error){
      if(created){
        const current=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
        if(current?.ino===created.ino&&current.dev===created.dev)fs.unlinkSync(file);
      }
      if(error.code==='EEXIST')throw new SongError(409,'已有同名用户录音。请选曲库中的版本，或填写更具体的歌名');
      throw error;
    }finally{if(ownsTemp)fs.unlinkSync(temp);}
  }finally{uploading.delete(directory);}
}
