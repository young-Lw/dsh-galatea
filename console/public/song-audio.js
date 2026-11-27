// The whole file stays on the browser side. Only a bounded PCM clip goes to the console.
const maxFileBytes = 64 * 1024 * 1024;
const maxFileSeconds = 10 * 60;

export function checkSongFile(file) {
  if (!file || !/\.(wav|mp3)$/i.test(file.name)) throw Error('请选择 WAV 或 MP3 文件。');
  if (!file.size || file.size > maxFileBytes) throw Error('文件为空或大于 64 MiB，请先截短。');
}

export async function readSongDuration(file) {
  checkSongFile(file);
  const url = URL.createObjectURL(file);
  const media = new Audio();
  try {
    const seconds = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('读取音频信息超时，请换一个文件。')), 12000);
      media.onloadedmetadata = () => { clearTimeout(timer); resolve(media.duration); };
      media.onerror = () => { clearTimeout(timer); reject(Error('浏览器无法读取这段音频。')); };
      media.preload = 'metadata';
      media.src = url;
    });
    if (!(seconds >= 1 && seconds <= maxFileSeconds)) throw Error('请选择 1 秒至 10 分钟内的源文件。');
    return seconds;
  } finally {
    media.onloadedmetadata = media.onerror = null;
    media.removeAttribute('src');
    media.load();
    URL.revokeObjectURL(url);
  }
}

export function slicePcm(buffer, start, seconds, stereo = false) {
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(seconds) || seconds < 1 || seconds > 30)
    throw Error('请检查起点和时长；小样可选 1–30 秒。');
  if (![1, 2].includes(buffer.numberOfChannels)) throw Error('请选择单声道或双声道音频。');
  const rate = buffer.sampleRate, first = Math.round(start * rate);
  const frames = Math.min(Math.round(seconds * rate), buffer.length - first);
  if (frames < rate) throw Error('从这个起点到文件结尾不足 1 秒。');
  const input = Array.from({length:buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
  const channels = stereo ? input.length : 1;
  const bytes = new Uint8Array(44 + frames * channels * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset,s) => { for(let i=0;i<s.length;i++) bytes[offset+i]=s.charCodeAt(i); };
  ascii(0,'RIFF'); view.setUint32(4,bytes.length-8,true); ascii(8,'WAVEfmt ');
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,channels,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate*channels*2,true);
  view.setUint16(32,channels*2,true); view.setUint16(34,16,true);
  ascii(36,'data');view.setUint32(40,bytes.length-44,true);
  let offset = 44;
  for(let i=first;i<first+frames;i++) {
    for(let ch=0;ch<channels;ch++) {
      const sample = channels===1 && input.length===2 ? (input[0][i]+input[1][i])*0.5 : input[ch][i];
      const limited = Math.min(1, Math.max(-1, sample));
      view.setInt16(offset,Math.round(limited*(limited<0?32768:32767)),true);
      offset+=2;
    }
  }
  return {bytes,seconds:frames/rate};
}

function base64(bytes) {
  const chunks=[];
  for(let i=0;i<bytes.length;i+=0x4000) chunks.push(String.fromCharCode(...bytes.subarray(i,i+0x4000)));
  return btoa(chunks.join(''));
}

export async function prepareSongClip(file,start,seconds,stereo=false) {
  checkSongFile(file);
  // decodeAudioData resamples to the context rate; don't play the source or request microphone access.
  const context = new OfflineAudioContext(stereo?2:1, 1, stereo?44100:32000);
  let buffer;
  try { buffer=await context.decodeAudioData(await file.arrayBuffer()); }
  catch { throw Error('无法解码文件，请尝试常规 WAV 或 MP3。'); }
  if(buffer.duration>maxFileSeconds+1)throw Error('文件超过 10 分钟，请先截短。');
  const clip=slicePcm(buffer,start,seconds,stereo);
  return {audio:base64(clip.bytes),seconds:clip.seconds};
}
