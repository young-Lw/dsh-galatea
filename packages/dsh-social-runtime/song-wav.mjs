// The browser supplies PCM16 WAV; the singing engine also produces float32 WAV.
const MAX_FILE_BYTES=6_400_000;
export function readSongWav(bytes,{generated=false,librarySeconds}={}){
  const invalid=()=>{throw new Error('请上传完整的 16–48 kHz 单声道或双声道 PCM16 WAV');};
  // Extended bounds apply only to administrator-owned library job artifacts.
  const extended=Number.isFinite(librarySeconds)&&librarySeconds>0&&librarySeconds<=362;
  const maxBytes=extended?Math.ceil(librarySeconds*48000*2*(generated?4:2))+65536:MAX_FILE_BYTES;
  if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>maxBytes||
    bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||
    bytes.readUInt32LE(4)!==bytes.length-8)invalid();
  let fmt=null,data=null,p=12;
  for(;p+8<=bytes.length;){
    const tag=bytes.toString('ascii',p,p+4),n=bytes.readUInt32LE(p+4),start=p+8;
    if(start+n>bytes.length)invalid();
    if(tag==='fmt '){
      if(fmt||n<16)invalid();
      const type=bytes.readUInt16LE(start),channels=bytes.readUInt16LE(start+2);
      const rate=bytes.readUInt32LE(start+4),byteRate=bytes.readUInt32LE(start+8);
      const align=bytes.readUInt16LE(start+12),bits=bytes.readUInt16LE(start+14);
      if(!((type===1&&bits===16)||(generated&&type===3&&bits===32))||channels<1||channels>2||
        rate<16000||rate>48000||align!==channels*bits/8||byteRate!==rate*align)invalid();
      fmt={type,channels,rate,align,bits};
    }else if(tag==='data'){
      if(data||!n)invalid();
      data=bytes.subarray(start,start+n);
    }
    p=start+n+(n%2);
  }
  if(p!==bytes.length||!fmt||!data||data.length%fmt.align)invalid();
  const frames=data.length/fmt.align;
  if(extended&&frames/fmt.rate>librarySeconds)invalid();
  return {...fmt,data,frames,seconds:frames/fmt.rate};
}
export function uploadWav(value,maxSeconds){
  // Check encoded length before decoding, including malformed, noncanonical input.
  if(typeof value!=='string'||value.length>4*Math.ceil(MAX_FILE_BYTES/3)||value.length%4||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('音频上传格式错误');
  const bytes=Buffer.from(value,'base64');
  if(bytes.toString('base64')!==value)throw Error('音频上传格式错误');
  const {seconds}=readSongWav(bytes);
  if(seconds<1||seconds>maxSeconds)throw Error('请上传 1–'+maxSeconds+' 秒的 WAV 片段');
  return {bytes,seconds};
}

function sample(wav,frame,channel){
  if(frame<0||frame>=wav.frames)return 0;
  const off=frame*wav.align+Math.min(channel,wav.channels-1)*(wav.bits/8);
  const v=wav.type===3?wav.data.readFloatLE(off):wav.data.readInt16LE(off)/32768;
  if(!Number.isFinite(v))throw Error('音频采样无效');
  return v;
}
function rms(wav){
  let sum=0;
  for(let i=0;i<wav.frames;i++)for(let c=0;c<wav.channels;c++)sum+=sample(wav,i,c)**2;
  return Math.sqrt(sum/(wav.frames*wav.channels));
}
export function mixSong(vocal,backing,librarySeconds,{mixBackingDb=-11}={}){
  if(typeof mixBackingDb!=='number'||!Number.isFinite(mixBackingDb)||mixBackingDb< -18||mixBackingDb> -6) {
    throw Error('mixBackingDb must be a number from -18 to -6');
  }
  const a=readSongWav(vocal,{generated:true,librarySeconds}),b=readSongWav(backing,{librarySeconds});
  if(Math.abs(a.seconds-b.seconds)>2)throw Error('伴奏和人声时长不匹配');
  const channels=Math.max(a.channels,b.channels),rate=a.rate;
  const frames=Math.max(a.frames,Math.round(b.seconds*rate));
  const gain=Math.min(4,rms(a)/Math.max(rms(b),1e-5)*10**(mixBackingDb/20));
  const mix=new Float32Array(frames*channels);
  let peak=0;
  for(let i=0;i<frames;i++){
    const t=i*b.rate/rate,j=Math.floor(t),f=t-j;
    for(let c=0;c<channels;c++){
      const bed=sample(b,j,c)*(1-f)+sample(b,j+1,c)*f;
      const v=sample(a,i,c)+bed*gain;
      mix[i*channels+c]=v;peak=Math.max(peak,Math.abs(v));
    }
  }
  const bytes=Buffer.alloc(44+mix.length*2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(channels,22);
  bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*channels*2,28);bytes.writeUInt16LE(channels*2,32);
  bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(mix.length*2,40);
  const scale=32767*Math.min(1,.95/Math.max(peak,1e-6));
  for(let i=0;i<mix.length;i++)bytes.writeInt16LE(Math.round(mix[i]*scale),44+i*2);
  return bytes;
}
