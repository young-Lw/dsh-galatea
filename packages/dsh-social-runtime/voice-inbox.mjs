import crypto from 'node:crypto';
import {wavDuration} from './voice.mjs';
const MAX=6*1024*1024;
export class VoiceInbox{
  constructor({config={},conn,fetcher=fetch,now=Date.now}){Object.assign(this,{config,conn,fetcher,now});this.cache=new Map();this.inflight=new Map();this.controllers=new Set();this.hour=[];this.stats={received:0,recognized:0,failed:0};}
  close(){this.closed=true;for(const c of this.controllers)c.abort();}
  async recognize(msg){
    const records=(Array.isArray(msg.message)?msg.message:[]).filter(s=>s.type==='record').slice(0,1);if(!records.length)return null;
    this.stats.received++;if(this.closed||!this.config.enabled)return{ok:false};
    const file=String(records[0].data?.file??'');
    // File reference is an opaque ID from the actual inbound event, never a path/URL.
    if(!/^[a-zA-Z0-9_{}.-]{1,220}$/.test(file))return{ok:false};
    const id=crypto.createHash('sha256').update(file).digest('hex');if(this.cache.has(id))return this.cache.get(id);
    if(this.inflight.has(id))return this.inflight.get(id);
    this.hour=this.hour.filter(t=>this.now()-t<3600000);if(this.hour.length>=60||this.inflight.size>=2)return{ok:false};this.hour.push(this.now());
    const controller=new AbortController();this.controllers.add(controller);
    const job=(async()=>{try{
      const endpoint=new URL(this.config.endpoint??'http://127.0.0.1:9881/asr');
      if(endpoint.origin!=='http://127.0.0.1:9881'||endpoint.pathname!=='/asr'||endpoint.search)throw new Error('ASR来源无效');
      const record=await this.conn.call('get_record',{file,out_format:'wav'}),base64=record?.base64;
      if(typeof base64!=='string'||base64.length>MAX*4/3+8||!base64.length||!/^[A-Za-z0-9+/=]+$/.test(base64))throw new Error('NapCat未返回有界音频');
      const audio=Buffer.from(base64,'base64');if(audio.length>MAX||wavDuration(audio)>90)throw new Error('语音过长');
      const response=await this.fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(90000)]),headers:{'content-type':'audio/wav'},body:audio});
      if(!response.ok)throw new Error('识别失败');const raw=await response.text();if(raw.length>10000)throw new Error('识别结果过长');
      const data=JSON.parse(raw),text=typeof data.text==='string'?data.text.trim().slice(0,1800):'';if(!text)throw new Error('未识别出内容');
      const result={ok:true,text};this.stats.recognized++;this.cache.set(id,result);if(this.cache.size>40)this.cache.delete(this.cache.keys().next().value);return result;
    }catch{this.stats.failed++;return{ok:false};}finally{this.inflight.delete(id);this.controllers.delete(controller);}})();this.inflight.set(id,job);return job;
  }
}
