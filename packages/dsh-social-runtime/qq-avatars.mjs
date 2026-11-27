const QQ = /^[1-9]\d{4,14}$/;
const MAX_BYTES = 32 * 1024;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function thumbnailType(bytes) {
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(PNG) &&
      bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.subarray(-8,-4).toString('ascii') === 'IEND') {
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    if (w && h && Math.max(w, h) <= 160) return 'image/png';
  }
  if (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length-2) !== 0xffd9) return;
  for (let at = 2; at + 4 < bytes.length;) {
    if (bytes[at++] !== 0xff) return;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (at + 2 > bytes.length || marker === 0xda || marker === 0xd9) return;
    const length = bytes.readUInt16BE(at);
    if (length < 2 || at + length > bytes.length) return;
    if ([0xc0,0xc1,0xc2].includes(marker) && length >= 8) {
      const h = bytes.readUInt16BE(at+3), w = bytes.readUInt16BE(at+5);
      return w && h && Math.max(w,h) <= 160 ? 'image/jpeg' : undefined;
    }
    at += length;
  }
}

// Callers supply only the two identities from the local deployment.
// No account lookup parameters or remote URLs are accepted by either UI.
export function createAvatarReader({fetcher=fetch, now=Date.now}={}) {
  const cache=new Map();
  async function thumbnail(qq) {
    const response=await fetcher('https://q1.qlogo.cn/g?b=qq&s=100&nk='+qq, {
      redirect:'error', credentials:'omit', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(1900),
    });
    if (!response.ok || Number(response.headers.get('content-length'))>MAX_BYTES) {
      await response.body?.cancel(); return null;
    }
    const parts=[];
    let size=0;
    for await (const chunk of response.body) {
      size+=chunk.length;
      if(size>MAX_BYTES)return null;
      parts.push(chunk);
    }
    const bytes=Buffer.concat(parts), type=thumbnailType(bytes);
    return type ? {bytes,type} : null;
  }
  return function read(qq) {
    if(typeof qq!=='string'||!QQ.test(qq))return Promise.resolve(null);
    const old=cache.get(qq);
    if(old && (old.until===null || old.until>now()))return old.result;
    if(!old && cache.size>=4)cache.delete(cache.keys().next().value);
    const entry={until:null};
    entry.result=thumbnail(qq).catch(()=>null).then(value=>{
      entry.until=now()+(value?6*3600000:120000);
      return value;
    });
    cache.set(qq,entry);
    return entry.result;
  };
}
