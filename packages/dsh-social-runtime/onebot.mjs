import fs from 'node:fs';
import { installBridge } from './index.mjs';
import { OneBotHost } from './onebot-host.mjs';
import { OneBotBridge } from './onebot-bridge.mjs';
import { OneBotConnection } from './onebot-transport.mjs';
import { startWeixin } from './weixin-chat.mjs';

export const name='dsh-social-onebot';
export const inject=['tools','agents','workspaceRegistry','sessionPersistence','systemPrompt','agentDefaultModel','agentPresets','approval','sessionTitle','attachments','llm'];
export function apply(ctx,raw={}) {
  const cfg=JSON.parse(fs.readFileSync(new URL('./deployment.json',import.meta.url),'utf8'));
  let stopWeixin;
  const host=new OneBotHost({ctx,cfg,raw,Bridge:OneBotBridge,Connection:OneBotConnection,install:(bridge,settings)=>{
      // Synchronous handoff: close the old writer before reading its files.
      stopWeixin?.detachLife();
      installBridge(bridge,settings);
    },
    log:(level,message)=>{if(level==='warn')console.warn('[social-onebot] '+message);}});
  ctx.effect(()=>{
    let closing=false;
    const started=host.start().then(()=>{
      if(!closing&&raw.enabled!==false&&!raw.dryRun&&!cfg.onebot?.dryRun)stopWeixin=startWeixin({ctx,cfg,runtime:()=>host.bridge?.social??host.retiring?.social});
    }).catch(error=>console.warn(error?.message==='ONEBOT_CORE_ALREADY_OWNED'
      ?'[social-onebot] 未取得连接独占锁，请检查是否已有同一部署在运行。'
      :'[social-onebot] 连接入口启动失败，请查看本机控制台。'));
    return async()=>{closing=true;await stopWeixin?.();const stopped=host.stop();await started;await stopped;};
  });
}
