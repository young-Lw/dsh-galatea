import {generateFactReview,readFact} from './event-facts.mjs';
import { canUseConnection, delegatedTasksEnabled, originalMember, taskChat, taskPolicy } from './reminder-delivery.mjs';

// A slow feed must never block a clock reminder or a QQ conversation.
export class FeedWatchWorker {
  constructor(rt, reader, {now=Date.now,review=(input,signal)=>generateFactReview(rt,input,signal)}={}) {
    this.rt=rt;
    this.reader=reader;
    this.review=review;
    this.now=now;
  }

  start() {
    const poll=()=>{
      this.tick().catch(()=>this.rt.status({feedWatchError:'暂时无法核查订阅'}));
    };
    this.timer=setInterval(poll,15_000);
    this.timer.unref?.();
    poll();
  }

  stop() {
    this.stopped=true;
    clearInterval(this.timer);
    this.controller?.abort();
    return this.work;
  }

  tick() {
    if (!this.work) this.work=this.drain().finally(()=>{this.work=null;});
    return this.work;
  }

  async drain() {
    const {rt}=this, store=rt.feedWatches, account=String(rt.cfg.botQQ ?? '');
    if (this.stopped || !canUseConnection(rt) || !/^[1-9]\d{4,14}$/.test(account)) return;
    if (!this.recovered && delegatedTasksEnabled(rt)) {
      store.recoverBlockedUploads?.(account);
      this.recovered=true;
    }
    if ((store.nextWakeAt(account) ?? Infinity)>this.now()) return;
    if (!delegatedTasksEnabled(rt)) {store.suspend(account);return;}
    // Other due sources wait for the next pass after four checks.
    for (let i=0;i<4 && !this.stopped && canUseConnection(rt);i++) {
      const claim=store.claimCheck(account);
      if (!claim) return;
      const {task}=claim, ref=taskChat(task);
      const policy=()=>taskPolicy(rt,task,ref);
      let reason=policy();
      if (!reason && !await originalMember(rt,task,ref)) reason='permission';
      if (this.stopped || !canUseConnection(rt)) {store.releaseCheck(claim);return;}
      reason=policy() ?? reason;
      if (reason==='disabled') {store.suspend(account);return;}
      if (!store.checkCurrent(claim)) continue;
      if (reason) {store.completeCheck(claim,{error:reason});continue;}
      const current=()=>!this.stopped && canUseConnection(rt) && !policy() && store.checkCurrent(claim);
      this.controller=new AbortController();
      let result;
      try {
        const options={scope:task.scope,turnId:'feed-'+claim.token,notBefore:claim.readAfter??task.notBefore,
          condition:task.condition??null,signal:this.controller.signal,isCurrent:current};
        result=task.condition?.kind==='fact'?await readFact(task,this.reader,options,this.review):await this.reader.read(task.url,options);
      } catch (error) {
        result={error:error?.code || 'unavailable'};
      } finally { this.controller=null; }
      if (this.stopped || !canUseConnection(rt)) {store.releaseCheck(claim);return;}
      reason=policy();
      if (reason==='disabled') {store.suspend(account);return;}
      if (store.checkCurrent(claim)) store.completeCheck(claim,reason ? {error:reason} : result);
    }
  }
}
