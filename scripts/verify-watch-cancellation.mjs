import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {SocialRuntime} from '../packages/dsh-social-runtime/index.mjs';
import {registerRecallTool} from '../packages/dsh-social-runtime/history-recall.mjs';
import {FeedReader} from '../packages/dsh-social-runtime/feed-reader.mjs';
import {FeedWatchWorker} from '../packages/dsh-social-runtime/feed-watch-worker.mjs';
import {ReminderDelivery} from '../packages/dsh-social-runtime/reminder-delivery.mjs';

const fair='https://fair.example.org/signup', releases='https://lighthouse.example.org/releases.xml';
const owner='711001', account='711002', scope='private:'+owner;
const hour=3600000, start=Date.parse('2026-12-03T09:00:00+08:00');
const scratch=realpathSync(tmpdir());

function temporaryRoot(t){
  const root=mkdtempSync(path.join(scratch,'galatea-cancel-'));
  t.after(()=>{
    assert.equal(realpathSync(root),root);
    assert.equal(path.dirname(root),scratch);
    rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  return root;
}

// The fixture records a request before returning its HTTP response. The QQ tool runs in between.
async function lab(root,clockStart){
  const state={clock:clockStart,open:false,version:'1.0',reads:[],messages:[]};
  const realNow=Date.now;
  Date.now=()=>state.clock;
  const site=createServer(async(req,res)=>{
    const signup=req.url==='/signup';
    assert.ok(signup || req.url==='/releases.xml');
    state.reads.push(signup?'报名页':'软件');
    if(signup && state.holdPage){
      state.holdPage.entered.resolve();
      await state.holdPage.release.promise;
    }
    const data=signup?'<html><main><p>报名'+(state.open?'现已开放':'尚未开放')+'。</p></main></html>':
      '<rss version="2.0"><channel><title>灯塔软件</title><item><guid>'+state.version+
      '</guid><title>灯塔软件 '+state.version+'</title><link>https://lighthouse.example.org/v'+state.version+'</link></item></channel></rss>';
    res.writeHead(200,{'Content-Type':signup?'text/html; charset=utf-8':'application/rss+xml; charset=utf-8'});
    res.end(data);
  });
  site.listen(0,'127.0.0.1');
  await once(site,'listening');
  const conn={connected:true,selfId:account,snapshot:()=>({identity:'verified'}),async call(action,params){
    assert.equal(action,'send_msg');assert.equal(params.message_type,'private');assert.equal(String(params.user_id),owner);
    state.messages.push(params.message.map(segment=>segment.data.text).join(''));
    if(state.holdReceipt){
      state.holdReceipt.entered.resolve();
      await state.holdReceipt.release.promise;
    }
    return {message_id:90000+state.messages.length};
  }};
  const rt=new SocialRuntime({opts:{conn,log(){},config:{enabled:true,dmPolicy:'open',allowFrom:[],sendIntervalMs:0}}},
    {root,adminRoot:root,botQQ:account,ownerQQ:owner,controls:{quietHours:'00:00-00:00',remindersEnabled:true}});
  const reader=new FeedReader(rt.web,{fetchPage:async(url,signal)=>{
    assert.ok(url===fair || url===releases);
    const target='http://127.0.0.1:'+site.address().port+new URL(url).pathname;
    const result=await fetch(target,{signal,redirect:'error'});
    return {url,statusCode:result.status,body:{kind:url===fair?'html':'text',content:await result.text()}};
  }});
  const worker=new FeedWatchWorker(rt,reader), delivery=new ReminderDelivery(rt);
  let tool, serial=clockStart===start?100:500;
  registerRecallTool({tools:{register:t=>tool=t}},()=>({rt,key:scope}));
  async function qq(words,args){
    const event={self_id:account,user_id:owner,target_id:account,sender:{user_id:owner},message_type:'private',
      time:state.clock/1000,message_id:String(++serial),message:[{type:'text',data:{text:words}}]};
    const source=rt.store.capture(scope,event,words,{directText:words});
    rt.active.set(scope,{source,sources:[source],startedAt:state.clock,controller:new AbortController()});
    try{return JSON.parse(await tool.execute({feedWatch:{...args,evidence:source.id}},{}));}
    finally{rt.active.delete(scope);}
  }
  return {state,worker,delivery,qq,
    async close(){
      state.holdPage?.release.resolve();state.holdReceipt?.release.resolve();
      try{await worker.stop();await delivery.work;await rt.close();}
      finally{Date.now=realNow;site.closeAllConnections();await new Promise(resolve=>site.close(resolve));}
    }};
}

const barrier=()=>({entered:Promise.withResolvers(),release:Promise.withResolvers()});
const cancel=qq=>qq('取消报名页的关注。',{action:'cancel',target:'报名页'});
const inspect=(qq,url)=>qq('这条关注现在怎么样？ '+url,{action:'status',target:url});
async function createFair(qq){
  const r=await qq('帮我关注这个展会，开放报名就告诉我。 '+fair,
    {action:'create',condition:{kind:'registration'},mode:'changes',modeWords:'开放报名就告诉我'});
  assert.equal(r.status,'saved',JSON.stringify(r));
}
async function checkCancelled(qq){
  const {task,status}=await inspect(qq,fair);
  assert.equal(status,'inspected');assert.equal(task.status,'cancelled');assert.equal(task.nextCheckAt,null);
  return task;
}

async function afterRestart(root){
  const l=await lab(root,start+24*hour);
  try{
    const cancelled=await checkCancelled(l.qq);
    l.state.open=true;l.state.version='1.1';
    await l.worker.tick();await l.delivery.tick();
    assert.deepEqual(l.state.messages,[]);
    l.state.clock+=hour;l.state.version='1.2';
    await l.worker.tick();await l.delivery.tick();await l.delivery.tick();
    const other=await inspect(l.qq,releases);
    assert.equal(other.task.status,'active');assert.equal(other.task.lastDelivery,'confirmed');
    assert.deepEqual(l.state.reads,['软件','软件']);
    assert.equal(l.state.messages.length,1);assert.match(l.state.messages[0],/灯塔软件 1\.2/u);
    return {cancelled:cancelled.status,nextCheck:cancelled.nextCheckAt,reads:l.state.reads,messages:l.state.messages};
  }finally{await l.close();}
}

if(process.argv[2]==='--after-restart'){
  const root=realpathSync(process.argv[3]);
  assert.equal(path.dirname(root),scratch);assert.match(path.basename(root),/^galatea-cancel-[a-zA-Z0-9]+$/u);
  console.log(JSON.stringify(await afterRestart(root)));
}else{
  test('官网请求已到站时在原 QQ 私聊取消；迟到的开放公告被丢弃，新进程只检查仍在关注的软件',async t=>{
    const root=temporaryRoot(t),l=await lab(root,start);
    try{
      await createFair(l.qq);l.state.clock+=1000;
      const software=await l.qq('关注灯塔软件的发版订阅源，有更新就告诉我。 '+releases,
        {action:'create',mode:'changes',modeWords:'有更新就告诉我'});
      assert.equal(software.status,'saved',JSON.stringify(software));
      await l.worker.tick();await l.delivery.tick();
      assert.deepEqual(l.state.reads,['报名页','软件']);assert.deepEqual(l.state.messages,[]);
      const before=(await inspect(l.qq,fair)).task;
      assert.equal(before.pageEvidence,'报名尚未开放');
      l.state.clock+=hour;l.state.open=true;l.state.version='1.1';
      l.state.holdPage=barrier();
      const work=l.worker.tick();
      await Promise.race([l.state.holdPage.entered.promise,work.then(()=>assert.fail('官网未收到正在检查的请求'))]);
      const ambiguous=await l.qq('取消这条关注。',{action:'cancel'});
      assert.equal(ambiguous.status,'selection_needed');assert.equal(ambiguous.items.length,2);
      const wrong=await l.qq('取消报名页的关注。',{action:'cancel',target:'lighthouse.example.org'});
      assert.equal(wrong.status,'selection_needed');
      const receipt=await l.qq('取消报名页的关注。',{action:'cancel',target:'fair.example.org/signup'});
      assert.equal(receipt.status,'saved',JSON.stringify(receipt));
      assert.equal(receipt.task.status,'cancelled');assert.deepEqual(l.state.messages,[]);
      l.state.holdPage.release.resolve();await work;await l.delivery.tick();await l.delivery.tick();
      const old=await checkCancelled(l.qq), other=await inspect(l.qq,releases);
      assert.equal(old.pageEvidence,before.pageEvidence);assert.equal(old.lastCheckAt,before.lastCheckAt);
      assert.equal(old.lastError,null);assert.equal(old.lastDelivery,null);
      assert.equal((await inspect(l.qq,fair)).changes.length,0);
      assert.equal(other.task.lastDelivery,'confirmed');assert.equal(other.changes.length,1);
      assert.equal(l.state.messages.length,1);assert.match(l.state.messages[0],/灯塔软件 1\.1/u);
      assert.equal((await l.qq('取消报名页的关注。',{action:'cancel'})).status,'already_cancelled');
      assert.equal((await l.qq('取消这条关注。',{action:'cancel'})).status,'selection_needed');
      assert.equal((await inspect(l.qq,releases)).task.status,'active');
      t.diagnostic(JSON.stringify({cancel:receipt.receipt,lateEvidence:old.pageEvidence,reads:l.state.reads,messages:l.state.messages}));
    }finally{await l.close();}
    const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--after-restart',root],
      {encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,NODE_TEST_CONTEXT:''}});
    assert.ifError(child.error);assert.equal(child.status,0,child.stderr);
    t.diagnostic(child.stdout.trim());
  });

  test('两处报名页都吻合时，模型从前文猜中一个网址也要请本人选择',async t=>{
    const l=await lab(temporaryRoot(t),start);
    try{
      await createFair(l.qq);
      const second='https://other.example.org/signup';
      const saved=await l.qq('另一个活动开放报名就告诉我。 '+second,
        {action:'create',condition:{kind:'registration'},mode:'changes',modeWords:'开放报名就告诉我'});
      assert.equal(saved.status,'saved');
      const choice=await l.qq('取消报名页的关注。',{action:'cancel',target:'fair.example.org/signup'});
      assert.equal(choice.status,'selection_needed');
      assert.deepEqual(choice.items.map(t=>t.url).sort(),[fair,second]);
      for(const url of [fair,second])assert.equal((await inspect(l.qq,url)).task.status,'active');
      const selected=await l.qq('请取消 '+fair,{action:'cancel',target:fair});
      assert.equal(selected.task.status,'cancelled');
      assert.equal((await inspect(l.qq,second)).task.status,'active');
    }finally{await l.close();}
  });

  for(const alreadySent of [false,true]){
    test(alreadySent?'QQ 已收到发送请求，取消后照实保存迟到回执且不重投':'官网变化已入队，原 QQ 取消后不投递',async t=>{
      const l=await lab(temporaryRoot(t),start);
      try{
        await createFair(l.qq);await l.worker.tick();
        l.state.open=true;l.state.clock+=hour;
        await l.worker.tick();
        assert.equal((await inspect(l.qq,fair)).changes.length,1);
        let inFlight;
        if(alreadySent){
          l.state.holdReceipt=barrier();inFlight=l.delivery.tick();
          await Promise.race([l.state.holdReceipt.entered.promise,inFlight.then(()=>assert.fail('未发起平台调用'))]);
        }
        assert.equal((await cancel(l.qq)).status,'saved');
        l.state.holdReceipt?.release.resolve();await inFlight;
        l.state.clock+=24*hour;await l.worker.tick();await l.delivery.tick();await l.delivery.tick();
        const row=await checkCancelled(l.qq);
        assert.equal(l.state.messages.length,Number(alreadySent));
        assert.equal(row.lastDelivery,alreadySent?'confirmed':null);
        assert.deepEqual(l.state.reads,['报名页','报名页']);
        t.diagnostic(JSON.stringify({alreadySent,status:row.status,messages:l.state.messages.length,receipt:row.lastDelivery}));
      }finally{await l.close();}
    });
  }
}
