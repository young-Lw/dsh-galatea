import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import QRCode from './weixin-qr.mjs';
import {initialOrigin,ilink,readLocal,saveBinding,scopeOf,tencentOrigin,wxFile} from '../packages/dsh-social-runtime/weixin-ilink.mjs';

export function createWeixinConsole(admin,request=ilink){
  const binding=()=>readLocal(wxFile(admin,'binding.json'));
  let pending=null;
  function cancel(){
    pending?.controller.abort();
    pending=null;
  }
  function view(){
    const b=binding(),s=readLocal(wxFile(admin,'status.json'));
    const same=b&&s?.revision===b.revision;
    const phase=!b?'unbound':!b.enabled?'paused':!same?(Date.now()-b.since<10000?'connecting':'offline'):
      ['expired','error'].includes(s.phase)?s.phase:Date.now()-s.at>55000?'offline':s.phase;
    if(pending&&Date.now()>pending.until){pending.controller.abort();pending.state='expired';pending.matrix=null;}
    const display=same||(b&&s?.scope===scopeOf(b)&&s.card===b.card);
    return {bound:!!b,enabled:!!b?.enabled,card:b?.card??'public',phase,
      ...(display?{received:s.received,accepted:s.accepted,result:s.result,model:s.model}:{}),
      ...(pending?{login:pending.state,matrix:pending.matrix}:{})};
  }
  async function watch(job,pin){
    const signal=job.controller.signal;
    try{
      while(job===pending&&Date.now()<job.until){
        const q=new URLSearchParams({qrcode:job.code});
        if(pin)q.set('verify_code',pin);
        let packet;
        try{packet=await request(job,'get_qrcode_status?'+q,undefined,signal,40000);}
        catch(e){if(e.name==='TimeoutError')continue;throw e;}
        if(job!==pending||Date.now()>=job.until)break;
        if(packet.status==='confirmed'){
          saveBinding(admin,{origin:packet.baseurl||job.origin,bot:packet.ilink_bot_id,user:packet.ilink_user_id,
            token:packet.bot_token,card:job.card,enabled:true});
          cancel();return;
        }
        if(packet.status==='need_verifycode'){job.state=pin?'wrong':'pin';return;}
        pin=undefined;
        if(packet.status==='scaned_but_redirect')job.origin=tencentOrigin(packet.redirect_host);
        else if(packet.status==='scaned')job.state='scanned';
        else if(packet.status!=='wait'){job.state=packet.status==='expired'?'expired':'failed';job.matrix=null;return;}
        await sleep(800,null,{signal});
      }
      if(job===pending){job.state='expired';job.matrix=null;}
    }catch{if(job===pending){job.state='failed';job.matrix=null;}}
  }
  async function command({action,card,pin}){
    const b=binding();
    if(action==='cancel'){cancel();return view();}
    if(action==='pin'&&['pin','wrong'].includes(pending?.state)&&/^\d{4,8}$/.test(pin)){
      pending.state='scanned';void watch(pending,String(pin));return view();
    }
    if(action==='pause'&&b){cancel();saveBinding(admin,{...b,enabled:false});}
    else if(action==='forget'&&b&&!b.enabled){cancel();fs.unlinkSync(wxFile(admin,'binding.json'));}
    else if(action==='resume'&&b&&!b.enabled&&['public','role'].includes(card)){
      cancel();saveBinding(admin,{...b,enabled:true,card});
    }else if(action==='scan'&&!b?.enabled&&['public','role'].includes(card)){
      cancel();
      const job=pending={origin:initialOrigin,card,controller:new AbortController(),state:'loading',until:Date.now()+300000};
      try{
        const data=await request(job,'get_bot_qrcode?bot_type=3',{local_token_list:[]},job.controller.signal);
        if(job!==pending)return view();
        const url=new URL(data.qrcode_img_content);
        if(!data.qrcode||url.protocol!=='https:'||url.username||url.password||!/(^|\.)qq\.com$/.test(url.hostname))throw Error();
        const qr=new QRCode(-1,1);qr.addData(data.qrcode_img_content);qr.make();
        Object.assign(job,{matrix:qr.modules,code:data.qrcode,state:'waiting'});
        void watch(job);
      }catch{if(job===pending)job.state='failed';}
    }else throw Error('INVALID_WEIXIN_ACTION');
    return view();
  }
  return {view,command,cancel};
}
