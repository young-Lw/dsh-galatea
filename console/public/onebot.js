(() => {
 const section=document.getElementById('view-services');
 if(!section)return;
 const panel=document.createElement('article');panel.className='panel onebot-panel';
 panel.innerHTML=`<div class="panel-title"><h2>QQ 连接 · OneBot 11</h2><span class="mini-tag">插件内置接入</span></div>
 <div class="onebot-status" id="onebot-status" aria-live="polite">正在读取连接状态…</div>
 <p class="onebot-intro">把 QQ 协议端的正向 WebSocket 地址填在这里。角色、记忆和生活仍由当前社交插件管理。</p>
 <form id="onebot-form" autocomplete="off">
 <label class="switch-row"><span><strong>启用 QQ 连接</strong><small>停用只暂停此连接，已有记忆保留。</small></span><input id="onebot-enabled" type="checkbox"><span class="switch"></span></label>
 <div class="onebot-fields"><label class="field">正向 WebSocket 地址 <span class="onebot-help" tabindex="0" role="note" aria-label="地址说明">?<span>从协议端复制 ws:// 或 wss:// 地址。需与已登录的 QQ 账号对应；令牌填写在单独的访问令牌栏。</span></span><input id="onebot-url" type="text" inputmode="url" maxlength="2048" placeholder="ws://127.0.0.1:3001" required spellcheck="false"></label>
 <label class="field">访问令牌 <span class="onebot-help" tabindex="0" role="note" aria-label="令牌说明">?<span>用于连接协议端，只保存在本机管理配置。已存令牌不会回显；留空保留。无需令牌的连接可明确清除。</span></span><input id="onebot-token" type="password" maxlength="4096" autocomplete="new-password" placeholder="留空保留已存令牌"><small id="onebot-token-state">尚未读取</small></label></div>
 <label class="onebot-clear"><input id="onebot-clear-token" type="checkbox">清除已存令牌</label>
 <details class="onebot-access"><summary>接收哪些私聊和群聊</summary>
 <div class="onebot-fields"><label class="field">私聊范围<select id="onebot-dm-policy"><option value="admin">仅已配置的管理员</option><option value="open">开启私聊（可限定账号）</option><option value="disabled">关闭私聊</option></select><small>主人与管理员沿用现有身份配置，不在此处另设。</small></label>
 <label class="field">私聊允许的 QQ 号<input id="onebot-dm-allow" type="text" maxlength="17000" placeholder="多个 QQ 号用逗号分隔" spellcheck="false"><small>在“开启私聊”时生效；留空允许所有账号，非空只接受所列账号。需要主人私聊时也请把主人列入。</small></label></div>
 <div class="onebot-fields"><label class="field">群聊范围<select id="onebot-group-policy"><option value="allowlist">仅指定群</option><option value="open">所有群</option><option value="disabled">关闭群聊</option></select><small>允许的群内消息可进入聊天记录、记忆与潜水整理，包括未提及角色的消息。主动发言仍按原设置决定。</small></label>
 <label class="field">允许的群号<input id="onebot-group-allow" type="text" maxlength="17000" placeholder="多个群号用逗号分隔" spellcheck="false"><small>选择“仅指定群”时，留空表示不接收任何群消息。</small></label></div></details>
 <div class="button-row"><button class="button primary" id="onebot-save" type="submit">保存连接</button><button class="button ghost" id="onebot-reload" type="button">重新读取设置</button></div>
 <p class="muted" id="onebot-save-note" role="status">保存后由在线 DSH 自动应用；聊天未启动时，下次启动加载。QQ 协议端保持登录即可。</p>
 </form>`;
 section.querySelector('#onebot-slot').append(panel);
 let revision='',loaded=false,dirty=false,saving=false;
 const byId=id=>document.getElementById('onebot-'+id),format=value=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'暂无记录';
 const errors={CONNECT_FAILED:'连接未建立，请核对地址与协议端是否开启。',AUTH_FAILED:'访问令牌未通过，请核对双方配置。',IDENTITY_MISMATCH:'协议端登录的 QQ 与角色配置不一致，收发已停止。',IDENTITY_UNAVAILABLE:'已连接，尚未确认登录账号。',CONNECTION_CLOSED:'连接已断开，等待恢复。',REQUEST_TIMEOUT:'协议端未及时响应。',CONFIG_INVALID:'连接配置不可用。',SEND_UNKNOWN:'上一次发送结果未知，没有自动重发。',SEND_REJECTED:'协议端拒绝了上一次发送。'};
 function render(view,{reload=false}={}){
  const c=view?.configuration,s=view?.connection;if(!c||!s)return;
  if(reload||!loaded||!dirty){revision=c.revision;byId('enabled').checked=c.enabled;byId('url').value=c.url;byId('token').value='';byId('clear-token').checked=false;byId('dm-policy').value=c.dmPolicy??'admin';byId('group-policy').value=c.groupPolicy??'allowlist';byId('dm-allow').value=(c.allowFrom??[]).join('，');byId('group-allow').value=(c.groupAllowFrom??[]).join('，');dirty=false;loaded=true;}
  byId('token-state').textContent=c.hasToken?'已保存令牌，内容不回显':'未保存令牌';
  let headline=!c.valid?(c.exists?'连接配置需要检查':'请先配置连接'):!c.enabled?'QQ 连接已停用':!s.applied?'新设置待 DSH 加载':!s.fresh?'暂未收到运行状态':s.ready?'已连接并确认 QQ 身份':s.transport==='connected'?'传输已连接，正在确认 QQ 身份':s.transport==='connecting'?'正在连接协议端':'QQ 连接未就绪';
  byId('status').innerHTML=`<strong>${esc(headline)}</strong><dl><div><dt>账号</dt><dd>${esc(s.identityVerified?s.selfId:'尚未确认')}</dd></div><div><dt>最近收到事件</dt><dd>${esc(format(s.lastEventAt))}</dd></div><div><dt>最近平台确认发送</dt><dd>${esc(format(s.lastSendConfirmedAt))}</dd></div></dl>${s.errorCode?'<p>'+esc(errors[s.errorCode]??'连接待检查')+'</p>':''}<small>平台确认发送表示接口已返回消息编号，不代表对方已读。</small>`;
 }
 async function reload(force=false){try{render(await json('onebot'),{reload:force});if(force)byId('save-note').textContent='已重新读取保存的连接设置。';}catch(e){byId('status').textContent=e.message;}}
 byId('form').addEventListener('input',()=>{dirty=true;byId('save-note').textContent='QQ 连接有修改，点「保存连接」确认。';});
 byId('reload').addEventListener('click',()=>reload(true));
 byId('form').addEventListener('submit',async event=>{
  event.preventDefault();if(saving||!loaded)return;saving=true;byId('save').disabled=true;byId('form').inert=true;
  try{const list=id=>byId(id).value.split(/[,，\s]+/).filter(Boolean);const v=await json('onebot',{enabled:byId('enabled').checked,url:byId('url').value.trim(),accessToken:byId('token').value,clearToken:byId('clear-token').checked,revision,dmPolicy:byId('dm-policy').value,allowFrom:list('dm-allow'),groupPolicy:byId('group-policy').value,groupAllowFrom:list('group-allow')});render(v,{reload:true});byId('save-note').textContent='连接设置已保存。下方显示聊天宿主的最新状态。';void poll();}
  catch(e){byId('save-note').textContent='未保存。'+e.message;toast(e.message);}finally{saving=false;byId('save').disabled=false;byId('form').inert=false;}
 });
 document.addEventListener('social-onebot-status',event=>render(event.detail));
 reload();
})();
