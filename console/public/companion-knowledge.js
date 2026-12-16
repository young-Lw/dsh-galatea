// Static, versioned console help. No IO, persistence or dependency on a model.
(() => {
  const id = (id, label) => ({id, label});
  const setting = (setting, label) => ({setting, label});
  const sharedSave = {...id('save-settings', '保存设置'), surface:'shell'};
  const popup = (key, label) => ({...id(key, label), surface:'extension'});

  // Use the same visible captions for prose, navigation and the build audit.
  function card(data) {
    const {controls, landing, steps, ...rest} = data;
    const expand = text => text.replace(/\{([\w-]+)\}/g, (_, key) => {
      if (!Object.hasOwn(controls, key)) throw new Error('未知的向导步骤入口：' + key);
      return '「' + controls[key].label + '」';
    });
    return {...rest, controls:Object.values(controls), target:controls[landing],
      steps:steps.map(expand), explanation:expand(rest.explanation), note:expand(rest.note)};
  }

  const entries = [
    card({
      id:'diagnose-qq', question:'QQ 断线怎么恢复？',title:'检查 QQ 连接',page:'services',pageTitle:'服务与诊断',scope:'当前部署的 QQ 账号',
      aliases:['QQ 断线了怎么办','怎么重新连接 QQ'],searchTerms:['QQ 断线','QQ 未连接'],
      controls:{qq:id('service-napcat-title','QQ 连接'),settings:id('station-config','QQ 连接设置')},landing:'qq',
      explanation:'先看{qq}里的提示。',steps:['本机客户端退出时，启动客户端并登录。','如果提示认证失败，打开{settings}核对地址、账号和令牌。'],note:'显示「QQ 身份已确认」后再回到今日总览。'
    }),
    card({
      id:'diagnose-voice',question:'语音服务未启动怎么办？',title:'恢复语音服务',page:'services',pageTitle:'服务与诊断',scope:'本机语音合成与识别',
      aliases:['语音服务怎么恢复','启动语音服务'],searchTerms:['语音服务未启动','语音合成未就绪'],
      controls:{voice:id('service-voice-title','语音服务')},landing:'voice',
      explanation:'在{voice}里分开查看合成和识别。',steps:['点「启动语音」，等待需要的项目显示就绪。','如果一直没有响应，再试「恢复语音」。'],note:'按需待机的引擎会自动唤醒。'
    }),
    card({
      id:'home-reply',question:'现在是谁在回 QQ？',title:'从首页查看 QQ 回复者',page:'home',pageTitle:'今日总览',scope:'当前安装的 QQ 聊天',
      aliases:['QQ 断线后谁负责回复','首页哪里看谁在回 QQ','我现在用的是氢还是 DSH','我只接氢为什么还要启动 DSH'],searchTerms:['今日总览','谁在回','QQ 回复者','只接氢','回复者'],
      controls:{reply:id('home-edit-reply','更换 QQ 回复者')},landing:'reply',
      explanation:'在「今日总览」看「QQ 文字回复者」和模型。显示待连接时，这位回复者暂时无法回 QQ。点「处理 QQ 连接」检查 OneBot。选择外部 Agent 后，DSH 宿主仍负责收发 QQ。',
      steps:['想换下轮文字回复者，点{reply}。','在「QQ 文字回复」选好后点「确认全局回复设置」，回首页查看结果。'],note:'已有和新开的聊天继承全局选择。群聊沿用自己的接话条件。'
    }),
    card({
      id:'external-agent',question:'怎么连 Antigravity 或其他 ACP Agent？',title:'设置外部 Agent 和桌面唤醒',page:'agents',pageTitle:'Agent 与额度',scope:'本机个人试用',
      aliases:['用桌面的启动脚本一键唤醒 Antigravity','外部 Agent 怎么试答','怎么设置外部 Agent 路径','怎么查看 Antigravity 有哪些模型','在哪里把 Antigravity 换成 Gemini 4 Neon'],searchTerms:['Antigravity','ACP','启动器','快捷方式','订阅','Hydrogen'],
      controls:{choice:id('external-agent-choice','外部 Agent'),models:id('external-agent-models','读取可用模型'),save:id('external-agent-save','确认连接设置'),check:id('external-agent-check','检查连接'),sample:id('external-agent-sample','发送示例消息')},landing:'choice',
      explanation:'只用 DSH 可以直接聊天。需要外部连接时，在{choice}选择要添加的程序。要随一键唤醒打开哪个 Agent，就在它的设置里勾选。',steps:['点{models}，从连接列出的原名中选模型，再点{save}。','点{check}检查协议握手。','展开示例，点{sample}查看当次模型的原答。'],note:'页首点任意一行余量查看详情。未上报时余量未知。QQ 发送宿主随本机服务启动，文字回复者可另选。'
    }),
    card({
      id:'antigravity-quota-reading',question:'看氢的额度还要装 agy 吗？',title:'读取 Antigravity 的额度',page:'agents',pageTitle:'Agent 与额度',scope:'本机已登录的官方 Antigravity CLI',
      aliases:['Antigravity app 怎么操作 /statusline','我还要下个 agy 吗','在哪里查氢的五小时和周额度'],searchTerms:['statusline','agy','氢的额度','五小时和周额度'],
      controls:{refresh:id('external-agent-quota','刷新额度')},landing:'refresh',
      explanation:'在「剩余额度」里选 Antigravity，点{refresh}。控制台会用已保存的官方 CLI 查五小时和本周余量。',
      steps:['先确认「连接与唤醒」里已保存可用的 Antigravity 连接。','选择它并点{refresh}。没有可用读数时查看提示。'],note:'需要持续查看时开启后台监测。已装官方 CLI 的电脑可以直接使用这两个功能；也可以在交互式 CLI 里配置可选的状态栏。'
    }),
    card({
      id:'quota-monitor',question:'关掉网页后还会监测氢的额度吗？',title:'自动查看五小时和周额度',page:'agents',pageTitle:'Agent 与额度',scope:'这台电脑的控制台服务',
      aliases:['怎么实时看到氢的额度','如何开启后台监测','氢的五小时和周额度在哪里一起看'],searchTerms:['实时额度','监测','后台监测','五小时','周额度'],
      controls:{agent:id('quota-agent','查看哪个 Agent'),enabled:id('external-monitor-enabled','后台刷新这个连接的额度'),save:id('external-monitor-save','确认后台监测设置')},landing:'agent',
      explanation:'启用{enabled}并点{save}。保持控制台服务运行，即使关掉浏览器也会继续查询。',steps:['在{agent}选已接入且支持查询的连接，再开启{enabled}。只用 DSH 时，这里只显示提供商上报的读数。','点{save}，看上次成功与下次检查时间。'],note:'退出控制台服务即停止，重开后按已保存的开关恢复。通常每两分钟查询一次。连接失败会延后重试；超过有效期的余量显示为未知。'
    }),
    card({
      id:'qq-live-routing',question:'氢用完后怎么让 DSH 接着回 QQ？',title:'一次设置 QQ 回复者和额度策略',page:'agents',pageTitle:'Agent 与额度',scope:'已接入的私聊与符合接话条件的群聊',
      aliases:['什么时候自动切回首选回复者','谁在回 QQ，什么时候会切换','氢额度恢复后自动切回','两种额度里只有五小时恢复会换回氢吗','我想在额度用完后暂停 QQ 回复','所有 QQ 聊天可以一起切换吗','为什么要一个个私聊启用','怎么给所有 QQ 聊天设置首选回复者'],searchTerms:['自动切换','暂停私聊','自动切回','恢复后','额度策略','氢用完'],
      controls:{primary:id('external-global-primary','QQ 首选回复者'),mode:id('external-global-mode','达到额度限制时'),resume:id('external-global-return','首选额度恢复后切回'),save:id('external-global-save','确认全局回复设置')},landing:'primary',
      explanation:'页首显示当前回复者、每个连接的剩余额度和切换规则。在「QQ 文字回复」选{primary}，在{mode}选暂停或使用备用，然后点{save}。新私聊直接继承，群聊按原接话规则加入。',steps:['想在氢恢复后自动用回它，选择备用回复者并勾选{resume}。','点{save}。回「今日总览」查看当前回复者或暂停状态。'],note:'氢的五小时和周额度都要有新鲜读数、且都高于保留线，才会在之后的来信切回。选用 DSH 接着回复时，使用你为 DSH 配置的模型服务。'
    }),
    card({
      id:'manual-agent',question:'怎么让氢和 DSH 在同一个 QQ 私聊接班？',title:'查看旧版指定私聊的回复与回执',page:'agents',pageTitle:'Agent 与额度',scope:'本人 QQ 私聊',
      aliases:['氢用哪个工作目录','怎么切回 DSH 看颜色','怎么看换 Agent 的 QQ 回执'],searchTerms:['手动接班','回复者','私聊','工作目录','消息号'],
      controls:{choice:id('external-manual-agent','下轮回复者'),save:id('external-manual-save','确认私聊回复者')},landing:'choice',
      explanation:'旧版指定私聊在高级设置里。启用全局 QQ 回复时，全局选择优先。使用指定私聊时，在{choice}选 DSH 或氢，点击{save}。',steps:['在原 QQ 私聊发纯文字，等答复送达后再切换。','在卡片顶部查看实际回复者和 QQ 消息号。','选「沿用日常聊天」并确认，可回到平时的聊天。'],note:'选择一个单次安排，两边就用同一张公开测试卡，可在 QQ 按事项名改时间。额度状态栏可稍后再接。'
    }),
    card({
      id:'agent-quota-preferences',question:'怎么保存首选 Agent 和低额度提醒？',title:'设置额度提醒和保留量',page:'agents',pageTitle:'Agent 与额度',scope:'本机控制台',
      aliases:['剩余额度提醒在哪里确认','怎么给氢留一点额度','额度用完能不切换吗','首选 Agent 改完怎么确认'],searchTerms:['额度','首选','确认保存','低余额','10%','保留量','自动切换'],
      controls:{primary:id('external-agent-primary','默认查看哪个 Agent 的额度'),warn:id('external-agent-warn-low','剩余 10% 时在本页提醒我'),save:id('external-agent-policy','确认保存额度设置')},landing:'primary',
      explanation:'选好{primary}，按需勾选{warn}并点{save}。',steps:['需要给 Agent 留一点额度时，选择保留方式并填写数值。','保存后，有效百分比降至 10% 或更低时，本页顶部会显示提醒。','要立刻换 QQ 回复者，到「QQ 文字回复」选择并点「确认全局回复设置」。'],note:'这里保存看谁的额度，以及何时提醒或保留余量。所有会话的回复者在「QQ 文字回复」里确认。'
    }),
    card({
      id:'model-routes', question:'怎么给 QQ 换模型？', title:'选择聊天和后台使用的模型', page:'agents', pageTitle:'Agent 与额度', scope:'本机角色使用的 DSH 模型',
      aliases:['怎么接 Gemini','怎么让后台继续用 DeepSeek','哪里切换聊天模型','怎么查看正在使用的模型'],
      searchTerms:['换模型','聊天模型','后台模型','提供商','Gemini'],
      controls:{catalog:id('dsh-models','读取 DSH 可用模型'),chat:setting('chatModelRoute','DSH 文字模型'),background:setting('backgroundModelRoute','DSH 后台模型'),save:sharedSave},landing:'chat',
      explanation:'先在 DSH 配置并授权提供商。点{catalog}，把选中的模型用作 DSH 文字或后台，也可以在{chat}填准确的提供商ID/模型ID。{background}留空跟随聊天，也可以填另一组。',
      steps:['在 DSH 确认模型可以使用。','在 Agent 与额度的「DSH 模型」填写设置，点{save}。','核对两项当前选择，再试一条文字消息和一个需要工具的委托。'],
      note:'配置 DSH 模型不会切换 QQ 回复者。保存后，DSH 新请求使用新模型，已经发出的请求用原模型完成。记忆整理和论坛阅读可用后台模型，会话压缩沿用当前聊天上下文的模型。识图需要模型接受图片。',
    }),
    card({
      id:'wake-local-services', question:'怎么一键唤醒 DSH 和本机服务？', title:'启动已配置的本机服务',
      page:'home', pageTitle:'今日总览', scope:'已初始化的独立安装或受管安装',
      aliases:['怎么启动 DSH','控制台怎么启动 QQ 和语音','一键唤醒要先装什么','点一键唤醒会启动什么','去哪里确认启动器'],searchTerms:['一键唤醒','启动清单','启动器'],
      controls:{wake:id('home-wake','一键唤醒'),edit:id('home-edit-wake','调整启动器')},landing:'wake',
      steps:['先读首页列出的服务和启动器，再点{wake}。','启动器失效时，点首页对应的「修复启动器」即可改这个连接的路径。也可以点{edit}调整随一键唤醒打开的 Agent，再点「确认连接设置」。'],
      explanation:'「一键唤醒范围」列出{wake}会尝试启动的项目。「服务状态」显示各项是否就绪。唤醒不会代你登录 QQ，也不会更换回复者。',
      note:'「服务与诊断」可查看启动结果。已有单独启动窗口的服务也可以从自己的窗口管理。',
    }),
    card({
      id:'forum-reading', question:'别自己去逛论坛', title:'管理角色空闲时的公开论坛阅读', page:'interests', pageTitle:'兴趣与好奇', scope:'角色在空闲生活中匿名阅读的公开帖子',
      aliases:['为什么休息时没有读帖','读论坛会打断聊天吗','怎么让她空闲时逛论坛','怎么关闭自动逛论坛','她看的帖子在哪里','怎么指定她去论坛看什么','读过帖子就会用梗吗','停止阅读一个公开主题','论坛原文撤掉后她还知道答案吗','只找到旧帖子还会继续查吗'],
      searchTerms:['逛论坛','论坛阅读','论坛看帖','自动读帖','公开委托','帖子阅读记录','公开主题'],
      controls:{enabled:setting('forumReadingEnabled','空闲时阅读公开论坛'),save:sharedSave,records:id('forum-reading-panel','公开主题与阅读记录'),assign:id('forum-reading-assign','保存公开委托')},landing:'enabled',
      explanation:'到「兴趣与好奇」关闭{enabled}并点{save}，角色就会停止接下来的论坛读取。想让她读指定的公开主题，可以在{records}填写允许公开搜索的词，再点{assign}。',
      steps:['调整{enabled}并点{save}。开启后每天最多有一个空闲时段可以读帖。','在{records}查看当前委托、找到的链接、实际读过的段落和仍不确定的内容。你也可以只停止其中一个主题。','要委托新主题，填写可公开搜索的词，也可以只提供公开帖子地址，再点{assign}。委托立即保存，在阅读开关开启且有合适空闲时段时才会处理。'],
      note:'开启「生活与心情」里的「模型补全生活细节」和本页阅读开关后，等一次新排的「发呆休息」。已有项目不会让位，聊天时先回消息。角色仅使用已允许外发的公开词。搜索摘要只能定位链接；能引用正文段落表示她确实读过。带着好奇问题读帖时，有答案就记回原题；有新出处才续查，旧材料先放下。再读发现依据已撤掉，原答案就失效。',
    }),
    card({
      id:'chat-perspective', question:'能让她有点自己的看法吗？', title:'让角色在聊天时表达自己的看法',
      page:'identity', pageTitle:'角色与称呼', scope:'角色在私聊和群聊中的普通回复',
      aliases:['怎么让她有自己的想法','希望她别总是顺着我说','怎么让角色聊聊自己的经历','不想让她总在聊天时提自己的事','在哪关闭聊天时的个人看法','她能有主见但别总把话题拉回自己吗','她为什么能同意我也能有不同看法','我正难过时她还会讲自己的经历吗','聊到一半只说那种氛围，她还能想到自己听过的歌吗','换个聊天她还会接着讲刚才的经历吗'],
      searchTerms:['自己的看法','自己的想法','自己的经历','顺着我说','聊天时的个人看法','聊天时提自己的事','有主见','话题拉回自己','不同看法','讲自己的经历','刚才的听歌经历','接着讲刚才的经历'],
      controls:{perspective:setting('chatPerspectiveEnabled','聊天时结合自己的经历与看法'),save:sharedSave}, landing:'perspective',
      explanation:'在「角色与称呼」打开{perspective}并点{save}。比如刚聊过一首歌，你接着说“那种氛围”，如果从这段对话能确定是哪首歌，她可以想起自己听这首歌时的感受。她可以自然认同你，有自己的看法时也可以说出理由。',
      steps:['到「角色与称呼」找到{perspective}，按需要打开或关闭。','点{save}后生效。关闭会停止为普通回复挑选这条额外材料。'],
      note:'默认关闭。只在同一会话的近期对话里接续话题。换话题、换会话或指代不清时就放下刚才的线索。你认真求助或倾诉时先回应你的需要，群友彼此聊天时可以安静。自己的看法、经历和好奇追问每轮共用一次机会，也可以都略过。好奇心强度在「全局设置」调整。',
    }),
    card({
      id:'share-discovery-once', question:'聊天里已经提过的新发现，还会主动再发一遍吗？', title:'了解聊天和主动分享如何接续',
      page:'identity', pageTitle:'角色与称呼', scope:'角色在当前会话想分享的有来源的新进展',
      aliases:['怎么避免同一个发现分享两次','她刚才聊过的事还会重复分享吗','没说出口的新发现下次还能聊吗','我说不聊这件事她还会追着说吗','没确认送达的分享会补发吗'],
      searchTerms:['重复分享','聊过的新发现','主动再发一遍','没说出口','分享两次','不聊这件事','没确认送达'],
      controls:{perspective:setting('chatPerspectiveEnabled','聊天时结合自己的经历与看法'),save:sharedSave}, landing:'perspective',
      explanation:'普通聊天中已经向你提到、且确认送达的新发现，下次主动分享时会跳过。如果当时没说，之后还要看话题是否合适、有没有原有的主动机会。你换题或说不想继续时，她会放下这次分享。',
      steps:['在「角色与称呼」打开{perspective}，点{save}后，普通聊天可以结合有依据的新进展。','想调整主动分享，去「主动与群聊」查看「让新进展成为开口理由」和该会话的主动设置。展开所选会话的事件摘要，可以区分普通回复已提到、当时略过和发送未获确认。'],
      note:'同一份新发现只有在回复确实提到且确认送达后才记为已分享。发送结果不明时暂停这次分享。用户没有接话、取消或重启都不会触发补发。',
    }),
    card({
      id:'shared-profile-scope', question:'全局记忆会共享哪些内容？', title:'查看全局记忆和私聊的边界', page:'continuity', pageTitle:'话题与记忆',
      scope:'同一 QQ 号在私聊和群聊中的常用画像、可共享的偏好和好感。私聊原文与摘要只留在原会话',
      aliases:['为什么开了全局记忆还是翻不到别人的私聊','能看到别人的私聊吗','群里能看到我的私聊原文吗','怎么知道全局记忆共享什么','私聊里说过的喜好在群里还记得吗','换个群她还认识我吗','全局记忆在哪里看','群里 @ 的人她能认出来吗','群里两个人同名怎么办','别人说私聊没回能知道为什么吗','没提群聊怎么想起我的口味','不想让她主动提群里说过的喜好','会把群友喜欢的记到我身上吗','昨天群里谁说了什么','她没发言也记得群里聊过什么吗','群里旁听的事能在私聊问吗','共同群查不到这个话题怎么办','刚在群里说过为什么私聊忘了','群里的话怎么在私聊接上','如何关联我的小号','小号会有管理员权限吗'],
      searchTerms:['全局记忆','共享画像','共享记忆','私聊原文','别人的私聊','跨会话记忆','同一个QQ','同一QQ','群里@','同名','私聊没回','共同群查不到','关联小号','小号关联'],
      controls:{scope:id('memory-sharing-scope','全局记忆会共享什么'),group:setting('crossChatEnabled','共同群话题跨会话回想'),save:sharedSave}, landing:'scope',
      explanation:'同一 QQ 号换到另一个群或私聊，角色仍能沿用这个人的常用画像、可共享的偏好和好感。每个私聊的原文和摘要只留在原会话。例如你说过喜欢乌龙茶，群里再聊茶时她可以记得你的口味，别人看不到当时的私聊记录。群里点 QQ 自带的 @ 或引用原消息，角色能区分谁在说话、在说谁。只发同名昵称时，她可能需要你指明。旁人说没收到回复，她能听懂转述，没依据就无法核实原因。',
      steps:['在「话题与记忆」看{scope}。想看某个人的画像和好感，可到「关系与画像」按昵称或 QQ 号找人。同名时核对 QQ 号。','需要在私聊里回想共同群话题时，打开{group}并点{save}。这个开关单独管理共同群回想。'],
      note:'即使开启共同群回想，私聊原文和摘要也只在原会话提供。跨会话沿用的是同一 QQ 的常用画像、可共享的偏好和好感。在 QQ 私聊里提到具体话题，也可以回想群友说过的话。问「昨天和今天群里谁提了帆船，你也接过话吗」，角色会按天核对发言和回执。普通 QQ 私聊里说「想吃点甜的」也可能让她想起你说过喜欢的甜品。只从本人发言取喜好，不新增共享画像。关闭共同群回想并保存可停用这类联想。只查最近七天的有限片段，未查到回复不能证明从没发过言。先核实成员身份和可见时段，群不明确时会先询问。查指定话题没有匹配时会返回空结果。要关联两个账号，主号私聊发「关联小号 QQ号」，小号在 24 小时内私聊发「确认小号关联」。之后角色在小号私聊里可以认出使用者，两个号的聊天记录和管理权限仍独立。',
    }),
    card({
      id:'friend-relay', question:'怎么让角色帮我给好友捎句话？', title:'请角色给指定好友带话', page:'personality', pageTitle:'主动与群聊', scope:'当前明确托付的单条口信及指定好友',
      aliases:['让她私聊另一个好友','怎么让她帮我带话','A 能叫角色去通知 B 吗','怎么让她去叫另一个人','代传时怎么设置好友的称呼','转达给好友后在哪里看回执'],
      searchTerms:['给好友捎话','捎句话','帮我带话','转达','代传','去叫另一个人','通知另一个好友'],
      controls:{allow:setting('relayEnabled','明确委托的好友转达'),save:sharedSave,who:id('target-select','选择已有群聊或私聊'),alias:id('target-aliases','转达用的唯一称呼'),targetSave:id('target-save','保存这个对象')}, landing:'allow',
      explanation:'可以让角色给一个已核实的 QQ 好友带一句话。打开{allow}并点{save}。在当前对话说清对象和口信，例如“帮我告诉小林，周六下午三点见”。小林要有允许的私聊，本轮用他的 QQ 号或已登记的唯一称呼来指定。',
      steps:['在「主动与群聊」的「互动规则」打开{allow}并点{save}。','要用称呼时，回到「单个会话」，在{who}选收件人的私聊，填{alias}并点{targetSave}。也可以直接在本轮给出他的 QQ 号。','回原会话，说清收件人和要带的话。之后在「互动规则」查看「最近的转达回执」。'],
      note:'本轮需要有明确的对象和口信，收件人须有允许的私聊并通过好友核对。对方不用先在本轮说话。好友转达只递交这条口信，结果不确定时不重发。',
    }),
    card({
      id:'chat-punctuation', question:'为什么群聊的回复还有句号？', title:'了解闲聊和正式回复的句尾', page:'identity', pageTitle:'角色与称呼', scope:'QQ 私聊和群聊的日常文字对话',
      aliases:['私聊没句号，群里怎么还有','为什么群里的闲聊还带句号','群聊和私聊结尾的标点有什么区别','能让闲聊别总用句号收尾吗','资料查询和正式答复还会带句号吗','聊天句尾的标点在哪里调'],
      searchTerms:['句号','带句号','没句号','句尾标点','回复标点','闲聊收尾'],
      controls:{habits:id('chat-style-habits','说话的小习惯')}, landing:'habits',
      explanation:'普通私聊和群聊的短句都可以直接收在最后一个字。问句、感叹、引文和正式答复保留相应标点。这个规则随聊天使用，无需打开口癖学习。',
      steps:['随口回一句可以省略结尾句号，资料查询、认真解释和引用原话时保留标点。群聊和私聊都按这条规则处理。到「角色与称呼」的{habits}可查看说明，句尾处理无需打开开关。'],
      note:'群聊和私聊都按当轮内容处理。日常随口说一句可以省略结尾句号，认真解释、查询资料和引用原话时保留标点。',
    }),
    card({
      id:'chat-register',question:'她怎么老说懂了、接得住？',title:'了解角色日常聊天的口气',page:'identity',pageTitle:'角色与称呼',scope:'角色在普通群聊和私聊里的表达',
      aliases:['为什么她老说这个我懂','她说话总像在确认听懂了','群聊说话能自然一点吗','弱气和元气人设会说得一样吗','聊天时别老说接得住','为什么每次都先重复我的意思','她怎么聊什么都像在写影评','我纠正她一句怎么还要总结','能不能有时就简单附和一句'],
      searchTerms:['这个我懂','老说懂了','接得住','聊天口气','确认听懂','聊天套话','腼腆','元气人设','写影评','总结立意','简单附和'],
      controls:{habits:id('chat-style-habits','说话的小习惯')},landing:'habits',
      explanation:'聊作品时，角色可以说自己偏爱哪一处。你纠正了一个意思，她可以停在改懂的那一点。闲聊允许半句或简单附和；明确问理由、约定或步骤时，她仍应把你问的事说清。模型实际怎么措辞，也受角色卡和前几轮聊天影响。',
      steps:['到「角色与称呼」查看{habits}。基本聊天方式随插件生效。想换自己的角色口气，可以在角色卡写一小段你愿意接着聊的对话。'],
      note:'「话题与记忆」的「参考近期说话节奏」启用时，只统计确认送达的合适台词。单说一次“懂了”很正常，角色也可以一直保有自己的口头禅。',
    }),
    card({
      id:'weixin-chat',question:'怎么连接微信私聊？',title:'用手机微信扫码聊天',page:'services',pageTitle:'服务与诊断',scope:'当前扫码的微信账号',
      aliases:['微信换绑后旧消息会重发吗','微信怎么查心情和兴趣','微信能查兴趣吗','微信查心情需要配对吗','只开微信生活还会继续吗','微信心跳会消耗模型额度吗','QQ和微信同时在线生活会算两次吗','QQ断线微信能收到QQ提醒吗','微信怎么查现在在做什么','微信能改行程吗','微信查生活','查好感度','单独查好感度','微信改了时间回QQ还能接上吗','微信和QQ怎么共享记忆','微信和QQ好感度怎么算','微信怎么关联QQ','微信怎么扫码','微信怎么连接','微信怎么收不到回复','在哪里暂停微信','怎么查看微信收发状态'],
      searchTerms:['微信','微信关联QQ','跨平台记忆','共享好感度','微信扫码','微信私聊','iLink','微信连接','微信收发'],
      controls:{wx:id('wx-title','微信私聊 · iLink')},landing:'wx',
      explanation:'在「服务与诊断」选微信使用的角色卡，点「扫码连接」，用你想和角色聊天的微信扫码确认。启动 DSH 后给机器人发一句文字。',
      steps:['在{wx}选择公开体验卡或当前部署的角色卡。','扫码确认后看「最近收信」和「本次回复」。想换卡或换账号，先点「暂停微信」。','想和 QQ 共用记忆和好感度，暂停后选当前部署的角色卡，填自己的 QQ 号。生成配对码，按提示私聊角色，确认关联后恢复连接。'],
      note:'选当前部署的角色卡，可以问「你在做什么，到几点？」。在微信或 QQ 私聊单独发「查心情」「查兴趣」或「查心情和兴趣」，本机直接返回角色近况。两端共用公开状态，无需配对。只列初始兴趣及来自生活、视频的可分享主题。查询时间和最近有据可查的更新时间分开显示。微信不能改行程，也不展示私人记录。打开生活日程后，QQ 或微信任一在线，都能补全生活细节和整理记忆。两端共用一份日程与后台额度，微信心跳不调用模型。QQ 提醒仍留在 QQ。只接扫码账号的一对一文字。使用 DSH 聊天模型。原始记录分开，关联后互看私聊片段。问约好的时间时，会按两边的发言顺序查找原话。若有好几场，可以补一句活动名。公开体验卡不共享。QQ 或关联后的微信可单独发送「查好感度」，直接读取当前分数，查询本身不计分。换绑后，新微信要重新配对 QQ。旧账号未发出的回复会取消，已发出但结果未知的消息不会重发。迟到回执只归旧账号，换绑后不补算好感度。腾讯受理后还需在手机确认是否可见。',
    }),
    card({
      id:'qq-documents',question:'怎么在 QQ 找群文件或批改附件？',title:'在原 QQ 会话找文件和批改',page:'services',pageTitle:'服务与诊断',scope:'当前允许聊天的 QQ 私聊或群聊',
      aliases:['撤回改稿还能取消吗','重启后改稿会重复发送吗','怎么让她批改我发的作文','怎么找群里上传的文件','群里两份同名文件怎么选','怎么让她改完把文件发回来'],
      searchTerms:['群文件','找文件','批改附件','批改文件','作文批改','修改文件','改稿'],
      controls:{qq:id('service-napcat-title','QQ 连接')},landing:'qq',
      explanation:'在原群 @ 角色，发「找群文件 比赛规则」。她会列出文件名、目录、日期和上传者。选好后发「批改文件 2，检查日期是否说清楚」。私聊可以先发 TXT 或 Markdown 附件再发「批改文件，看看哪段读起来重复」。',
      steps:['在「服务与诊断」看{qq}是否已连接。','在 QQ 里发文件或引用原附件，再说「批改文件」并补充要求。群里要 @ 角色。想要改稿文件就用「修改文件」。'],
      note:'查群文件用本群的目录。查看正文限 UTF-8 的 TXT 和 Markdown，最多 6000 字。批改使用 DSH 配置的聊天模型，结果回原会话。收到撤回通知后停止未提交的回复。已经交给 QQ 的附件无法保证收回。微信暂不支持语音或批改附件。同一条文件委托在重启后重复到达时不会再次上传。结果未知时先查看原会话，确实没收到再重新发起委托。',
    }),
    card({
      id:'qq-recall',question:'撤回打错的消息后她会等我重发吗？',title:'查看 QQ 撤回后的回复方式',page:'global',pageTitle:'全局设置',scope:'当前 QQ 私聊或群聊中可核对的消息',
      aliases:['我打错字撤回重发她会看哪句','撤回后我换个话题呢','为什么撤回后她还在回旧消息','我撤回后没再说话会怎样','群友撤回时会等一下吗'],
      searchTerms:['消息撤回','撤回重发','撤回后','打错撤回','旧消息','撤回消息'],
      controls:{notice:id('qq-platform-actions','QQ 撤回与戳一戳')},landing:'notice',
      explanation:'底座通知撤回后，插件按原会话和消息号取消还在排队或准备发送的旧答复，给发言者留出改口的时间。再发一句就从仍有效的消息继续；改聊别的也可以。已经送出的气泡可能已经被看见。',
      steps:['到「全局设置」的{notice}查看说明。直接在原 QQ 会话撤回；想更正时，把新说法发在同一会话。'],
      note:'插件需要及时收到可核对的撤回通知。接下来 90 秒给同一人留出改口的机会；新消息可以马上接续，到期也不会补答旧句。平台已经接到的发送可能早于撤回通知。',
    }),
    card({
      id:'qq-poke',question:'她能察觉我戳一戳吗？',title:'了解戳一戳如何进入聊天',page:'global',pageTitle:'全局设置',scope:'启用内置 OneBot 且已允许聊天的原会话',
      aliases:['QQ戳一戳她看得到吗','群里戳了别的人她会认错吗','只戳她一下会马上回答吗','怎么让她知道我刚戳过她'],
      searchTerms:['戳一戳','戳了','戳她','拍一拍'],
      controls:{notice:id('qq-platform-actions','QQ 撤回与戳一戳')},landing:'notice',
      explanation:'你戳角色后，这个动作可随你在同一会话紧接的正常发言带给角色。只戳一下时可以安静。群友互戳、角色戳别人各有自己的方向，聊天里不会把它们算成你戳角色。',
      steps:['到「全局设置」的{notice}查看说明。可在原会话继续正常聊天，角色可以按当时的情景回应。'],
      note:'动作提示最长保留 60 秒。底座须报告发起人和目标；同会话同一人短时间重复戳只算一次。角色是否提起它取决于当前聊天。',
    }),
    card({
      id:'reply-pacing',question:'怎么让角色别秒回？',title:'调整 QQ 聊天回复的等待',page:'global',pageTitle:'全局设置',scope:'QQ 私聊和群聊的聊天回复',
      aliases:['为什么我已经补完还被追问','话说一半她会等多久','怎么让她别秒回','消息回得太快了怎么办','怎么让长回复晚一点发','一次回好几条，能隔一会再发吗','打字越多可以等久一点吗','生活感回复延迟在哪','语音合成完还要再等吗','QQ 语音合成时间算进回复延迟吗'],
      searchTerms:['秒回','回得太快','回复太快','多条连发','分条发送','长回复','聊天回复延迟','语音发送等待'],
      controls:{pace:setting('delayEnabled','聊天回复延迟'),save:sharedSave},landing:'pace',
      explanation:'到「全局设置」的「回复节奏」，打开{pace}后点{save}。文字或台词越长，留出的时间越长，有上限。一轮先发语音时，从开始准备语音算起，音频备好后只等剩余时间。',
      steps:['在「回复节奏」打开{pace}。','点{save}，运行中的聊天服务读入设置后生效。'],
      note:'普通 QQ 回复的首条按字数留出 2 至 8 秒，文字从回复备好时算起，语音从开始准备时算起。同一轮后续按字数留出 1.8 至 3.5 秒，从上一条确认送达算起。紧急求助跳过这段等待。普通消息合并停顿用于等你连着发来的几句话。QQ 私聊里，角色觉得话没说完时最多再等两秒。追问交给 QQ 前收到补句，会合起来重答一次。已经发出的消息可能与你的补句撞在一起。',
    }),
    card({
      id:'culture-understanding',question:'只想让她听懂梗，别跟着说',title:'选择角色能怎样使用圈内用语',page:'identity',pageTitle:'角色与称呼',scope:'有来源的群内用法和已允许的表达学习资料',
      aliases:['怎么让她理解群里的梗','让角色看懂圈内用语','只懂梗别模仿','关闭梗的理解','怎么关闭圈内用语理解','为什么听懂一句却没跟着说','我先玩梗她可以接吗','能让她偶尔自己先玩梗吗','不希望她拿我的话玩梗怎么办','哪里能看她上次接梗的依据'],
      searchTerms:['听懂梗','理解群里的梗','懂梗','只理解','圈内用语','别跟着说','别模仿','接梗','自己先玩梗'],
      controls:{understand:{...setting('cultureExpressionMode','圈内用语的表达范围'),options:{off:'关闭',understand:'只理解',respond:'对方先用时可接',initiate:'合适时可偶尔先用'}},save:sharedSave},landing:'understand',
      explanation:'到「说话的小习惯」找到{understand}。想让角色听懂就选「只理解」；希望你先开玩笑时她也可以接，选「对方先用时可接」。调整后点{save}。',
      steps:['在{understand}选所需范围，再点{save}。「合适时可偶尔先用」还要有稳定兴趣或当前会话的独立用例。想恢复普通说法，可改回「只理解」；选择「关闭」可暂停这项功能。','聊天中积累释义还需开启连贯相处和话题记忆，群内未参与的消息需开启潜水整理。查看或更正时，到「话题与记忆」选原群，再展开「本群的称呼和说法」。'],
      note:'默认关闭，旧版开启的理解开关会接续到「只理解」。认真求助时先帮忙；对方说“别这么说”后收住。额外表达和个人看法、好奇追问共用一次机会。「最近一次有材料的回复」显示已确认回复的依据类别、当时允许的范围和是否记录了应和或先用。单纯解释含义不算接梗，听起来是否合适仍要结合原对话。'
    }),
    card({
      id:'group-term-meanings',question:'怎么查看一个词在这个群是什么意思？',title:'查看或更正本群的释义',page:'continuity',pageTitle:'话题与记忆',scope:'所选群聊',
      aliases:['她为什么把这个词用在这个群','群友解释不一样在哪里看','去哪里改群里梗的意思','如何停用这个群里的梗','群里同一个梗有两种意思怎么办'],
      searchTerms:['群内释义','群词典','查看本群用法','改群里梗的意思','群友解释不一样','停用这个群里的梗'],
      controls:{scope:id('continuity-scope','选择要查看的群或私聊')},landing:'scope',
      explanation:'到「话题与记忆」，在{scope}选中原群，展开「本群的称呼和说法」。开启用语理解后可以对照不同释义、语境和最近依据的日期。需要更正时点「修正释义」，写好后点「保存释义」。',
      steps:['在{scope}选中原群，展开「本群的称呼和说法」。','查阅每个意思和它出现的语境，区分使用、引用、解释和否定。需要统一维护用法时可修正并保存，也可点「停用这条说法」。'],
      note:'同名词按群分别核对。群友自己改口只修正他先前的意思；其他人的解释有依据时仍可各自保留。'
    }),
    card({
      id:'learned-expressions', question:'怎么让角色学别人说话的口癖？', title:'管理角色可以学习的说法',
      page:'identity', pageTitle:'角色与称呼', scope:'使用本机角色的会话。聊天中学到的说法只在原群或原私聊参考。',
      aliases:['可以从聊天学网络用词吗','想让她跟群友学口头禅','能从网页和视频学说法吗','关掉她学网络用语','学口癖会不会影响原来的人设','群里撤回的消息还会被用来学口癖吗','为什么她学了群里的口头禅却没用','她会照搬帖子里被吐槽的话吗','为什么我求打气时她才用群里的梗','问几点开门会跟着说群里的梗吗'],
      searchTerms:['口癖','口头禅','口头习惯','网络用词','网络用语','从网页和视频学','学别人说话','学习新说法'],
      controls:{learn:setting('learnedExpressionsEnabled','学习并借用新说法'),media:setting('mediaExpressionLearningEnabled','也从公开网页和视频学习'),save:sharedSave}, landing:'learn',
      explanation:'在「说话的小习惯」打开{learn}。角色参考聊天者亲自说过的话。你没提那个词时，要有独立用例，角色才偶尔有机会按用意借词。你想壮胆，她可以取一句群友常用的鼓劲话，也可以自己说；你问几点开门，她可以直接答时间。跟特定场合有关的口头禅还要对得上原来的情境。收到 QQ 撤回通知后，那条消息不再算用例。想加入公开网页与视频来源，再打开{media}。别人引用或批评一句话，不代表他们自己习惯这样说。',
      steps:['在「说话的小习惯」打开{learn}。聊天里的用法按来源会话分别参考。','需要加入公开网页正文、视频字幕或转写时，打开{media}。改好后点{save}。'],
      note:'两项都默认关闭。关掉总开关并保存会暂停学习和使用，已有记录保留。只关媒体开关可继续从聊天学习。开启圈内用语功能时，文化材料另按所选表达范围和本轮场合核对。角色卡、自称和已设的语气偏好始终优先，私人陪读材料不参与学习。',
    }),
    card({
      id:'target-frequency', question:'让她更常主动找我', title:'调整一个私聊或群的主动频率',
      aliases:['怎么只调这个群的主动频率','为什么她总提同一件事','我说不用纠结了还会再问吗','我已经听过语音了还会再问吗'],
      page:'personality', pageTitle:'主动与群聊', scope:'选定的会话',
      controls:{
        who:id('target-select','选择已有群聊或私聊'), allow:id('target-proactive','允许对这个对象主动开口'),
        period:id('target-unit','平均周期'),
        count:id('target-mean','平均机会数'), save:id('target-save','保存这个对象'),
      }, landing:'who',
      steps:[
        '进入「单个会话」，在{who}里选中要调整的私聊或群，打开{allow}。',
        '在{period}点「每天」或「每周」。在同一周期内调高{count}，点{save}，看按钮旁的保存结果。',
      ],
      explanation:'先选要调整的会话。按同一个{period}调高{count}，这个会话就会更常有开口的机会；今天已经排好的机会照旧。',
      note:'今天排好的机会不会重抽。QQ 私聊里，语音没进展时先不催，发出后最多主动问一次听感。听过后不再追问。好奇心和相关兴趣会让她偶尔聊起新的练习，没发成和听过后各最多一次。说「不用纠结」就翻篇。选中会话看「今天的主动交流」了解原因。一定提醒照常发送。',
    }),
    card({
      id:'quiet-hours',question:'怎么调整所有聊天的静默时段？',title:'给所有会话设置安静时间',page:'global',pageTitle:'全局设置',scope:'所有私聊和群聊',
      aliases:['夜里不想收主动消息','手账通知的安静时间在哪改'],searchTerms:['静默时段','静默时间','夜间免打扰'],
      controls:{hours:setting('quietHours','主动发言和手账通知的静默时段'),save:id('save-quiet','保存静默时段')},landing:'hours',
      explanation:'在{hours}分别选开始和结束时间，按 UTC+8，可以跨午夜。',steps:['选 22:30 到次日 07:30，核对时间轴后点{save}。','在按钮上方核对已保存时段。需要午休时可再添加一段。'],note:'主动发言暂停，手账通知含「一定提醒」跳过本次，不补发。普通消息仍可接话。'
    }),
    card({
      id:'global-proactive', question:'所有会话都不主动', title:'检查所有会话的主动交流总控',
      page:'global', pageTitle:'全局设置', scope:'所有会话',
      controls:{
        allow:setting('proactiveEnabled','允许主动交流'), quiet:setting('quietHours','主动发言和手账通知的静默时段'),
        gap:setting('proactiveCooldown','两次主动发言至少间隔'), max:setting('proactiveMax','每小时主动发言上限'), save:sharedSave,
      }, landing:'allow',
      steps:[
        '在主动交流总控中核对{allow}。静默时间在本页顶部单独保存。',
        '如果开关已开，再检查{gap}（分钟）和{max}；确需调整时，修改后点{save}。',
      ],
      explanation:'这个开关管所有会话。如果已经打开，先看看现在是否落在{quiet}里，再看两次开口之间要等多久。',
      note:'这些是所有会话共用的限制，各对象还有自己的平均机会数。单凭这个问题无法确定哪一项实际挡住了发言。',
    }),
    card({
      id:'planner-mention-chance',question:'怎么把手账偶尔聊起的概率调到零？',title:'调节偶尔聊起的概率',page:'planner',pageTitle:'手账',scope:'所有会话的普通日程',
      aliases:['关闭下午茶闲聊','一定提醒还会发吗','手账日程聊起概率'],controls:{chance:setting('plannerMentionChance','手账日程聊起概率'),save:sharedSave},landing:'chance',steps:['在{chance}选择概率，拖到最左就是 0%。点{save}生效。'],explanation:'普通日程默认 10%，还需要原会话有主动机会。已有的到点提醒照常发。',note:'改一条安排的提醒方式，到「我的日程委托」选择后保存。',
    }),
    card({
      id:'create-reminder', question:'建一个提醒', title:'在手账建一个到点提醒',
      page:'planner', pageTitle:'手账', scope:'本人私聊或可选群',
      controls:{
        new:id('planner-new','新建安排'), kind:{...id('planner-kind','安排类型'),options:{reminder:'个人日程'}},
        delivery:id('planner-delivery','到时候怎么做'), who:id('planner-scope','接收会话'), text:id('planner-text','提醒事项'),
        repeat:{...id('planner-repeat','重复方式'),options:{once:'单次',daily:'每天',weekdays:'工作日（周一至周五）',weekly:'每周'}},
        save:id('planner-submit','保存安排'),
        enabled:setting('remindersEnabled','启用到点提醒与持续关注'), settings:sharedSave,
      }, landing:'new',
      steps:[
        '在周历选中时段，或点{new}。在{kind}中选“个人日程”，在{delivery}选“一定提醒”。',
        '选择{who}，填入{text}、日期和时间（UTC+8）。在{repeat}选单次、每天、工作日或每周，最后点{save}。',
      ],
      explanation:'选好{who}和时间，只提醒一次或每周都提醒都可以。填好以后，由你点{save}建单。',
      note:'如果新建按钮不可用，检查{enabled}是否已打开并点过{settings}，以及是否有可选的接收会话。',
    }),
    card({
      id:'planner-agenda', question:'怎么看这周有什么安排？', title:'在周议程看接下来的安排', page:'planner', pageTitle:'手账', scope:'手账中选中的一周',
      aliases:['怎么快速找到周五的安排','怎么看原委托再回周议程','只改这一次怎么操作','本周日移到周一','这次办完了怎么撤销','怎么勾选这次办完','打开周议程','手账能按群筛选吗','怎么看群里的提醒','在哪按时间看本周的委托','看本周安排列表','怎么只看核查和汇总'],
      searchTerms:['周议程','周安排','列表','按时间','按会话','按类型','筛选','原委托'],
      controls:{agenda:id('planner-show-agenda','周议程'),scope:id('planner-agenda-scope','会话'),kind:id('planner-agenda-type','类型')},landing:'agenda',
      explanation:'点{agenda}，七个日期下方显示筛选后的数量。点日期跳到当天，再点要改的安排。填好新日期时间，点「只改这一次」。勾选办完或撤销都只作用于这一项的这一次。周议程默认按天列出个人提醒。想核对后台排期，可以切换类型查看来源核查或变化汇总。日程的投递记录在「我的日程委托」。',
      steps:['打开{agenda}。用{scope}只看本人私聊或某个群，再用{kind}挑日程与提醒、来源核查或变化汇总。','点任意一行打开原委托，点「返回周议程」接着看刚才的位置。所看的周和两个筛选都会保留。切周和筛选无需保存。'],
      note:'QQ 里托付的提醒也会出现在手账。需要按时发送时，电脑、DSH 和 QQ 连接须在线。',
    }),
    card({
      id:'planner-tracking', question:'怎么改 UP 主追更时间？', title:'打开追踪与监测', page:'planner', pageTitle:'手账', scope:'本人的来源关注',
      aliases:['UP 主更新了怎么没通知','B 站追更检查失败','追更回话为什么像系统通知','她答应追更之后去哪核对','查到一半取消关注还会发吗','怎么取消报名页的关注','取消后重启会恢复吗','同页有旧赛程和更正看哪句','旧公告置顶会不会多提醒','票价跌破多少才提醒','比赛改期为什么没提醒','两处公告说法冲突去哪看','怎么只关注活动换场地','没有网址怎么关注比赛','同名活动怎么选官网','我选的比赛去哪改检查时间','展会开放报名怎么关注','展会报名页怎么改检查时间','网页打不开去哪看原因','追踪与监测在哪里','去哪里改追更时间','我让她盯的 UP 主在哪里','查看后台查稿结果','怎么看关注的订阅'],
      searchTerms:['追踪与监测','追更','UP 主','查稿','报名页','展会','公告冲突','条件核实','改期','关注来源','检查时间'],
      controls:{open:id('planner-show-tracking','追踪与监测'),scope:id('planner-tracking-scope','接收会话'),add:id('planner-new-watch','新建关注')}, landing:'open',
      explanation:'打开{open}，选好{scope}。点整行打开该项原委托，里面可以查看核查记录或点「修改关注」。点「返回追踪列表」会回到刚才的位置。只有名称时先在 QQ 说想盯什么，再选候选编号。',
      steps:['在手账点{open}。已有的 QQ 委托会列在这里，也可以点{add}，选「按我说的条件核实」，填上你等的事实变化。关注公开信息可选「网页新增正文」并填写要看的关键词。看展会报名时，选「网页开放报名」并填上报名页地址。','改完点「保存关注设置」。回到原 QQ 会话，可以问展会报名页上次为什么没查到，或带上 UP 主 UID 问最近更了什么。要停掉一项，在这里点该项的「取消关注」，或在原会话说「取消报名页的关注」。有两项报名页时，发想取消的那项网址。'],
      note:'B 站投稿按 UID 查公开列表。固定时间检查遇到临时网络故障，会在 15 分钟、再过 1 小时各补查一次，下一次正常时点更早就按原时点查。仅新稿通知，改标题不会再发。要看有没有真的查到，打开这项关注，核对上次成功看到的原文和下次检查时间。首次只记现状。同页保留旧公告时，可在「上次成功看到」核对当前原句，在「核查记录与条目」看变更前后的原文。若等票价低于 80 元，从 90 降到 75 会提醒，接着降到 70 会保持安静。核实变更后可看前后原句；两处公告说法冲突时，在原会话问「哪两处说法不一致？」或在这里打开各自的原文。',
    }),
    card({
      id:'planner-day', question:'手机手账怎么切到另一天？', title:'在手账选择要看的一天', page:'planner', pageTitle:'手账', scope:'当前打开的手账',
      aliases:['手机上怎么看星期五的安排','手账只能看一天怎么换日','手机周历切换日期','怎样在手机日历里看明天','手账怎么跳到下个月的某一天'],
      searchTerms:['手机手账','手机周历','手账切日','换日','星期几的安排','选择日期'],
      controls:{pick:id('planner-pick','选日期'),calendar:id('planner-show-calendar','周历'),days:id('planner-weekdays','选择本周要查看的一天'),today:id('planner-today','回到本周')}, landing:'pick',
      explanation:'在手机上点周一至周日中想看的日期，当天的小时表就会换过来。想看较远的一天，点{pick}直接跳转。',
      steps:['打开{calendar}，在上方的星期行点一天，往下滑就能看当天的 24 个小时。点某个小时格，可以从这个时段开始安排。','点「上一周」或「下一周」翻周，也可以点{pick}选年月和具体日期。想回当前周时点{today}。'],
      note:'切换日期只改变当前视图。新建安排要在表单里另点「保存安排」。',
    }),
    card({
      id:'start-reading', question:'开启陪读', title:'在所选网页开始陪读',
      page:'global', pageTitle:'全局设置', scope:'本人选定的浏览器标签页',
      aliases:['Windows 怎么安装陪读扩展','浏览器陪读怎么配对','为什么网页陪读提示尚未配对','首次安装怎样开启浏览器陪读'],
      controls:{
        share:setting('browserShareEnabled','允许本人选页共享'), image:setting('browserShareScreenshotAllowed','允许共享截图'),
        save:sharedSave, preview:popup('read-view','准备陪读当前页'), start:popup('live-start','开始连续陪读'),
      }, landing:'share',
      steps:[
        '首次使用先按手册注册 Windows 本机桥接，在 Chrome 或 Edge 的扩展管理中加载「网页陪读」，并启动角色所在的 DSH 和 OneBot。',
        '打开{share}；要一起看画面时也打开{image}，再点{save}。',
        '到目标网页打开已配对的陪读扩展，点{preview}，核对预览。需要截图时勾选“一起看画面”，然后点{start}。',
      ],
      explanation:'先按随包手册配对浏览器扩展，并确认角色的 DSH 和 QQ · OneBot 已就绪。控制台的{share}负责授权，实际陪读在你选中的网页上开始。想一起看画面，记得同时勾选{image}和扩展里的截图选项。',
      note:'开始后可以直接在本人 QQ 私聊问这页。同标签同源换页会续接；换站要在新页重新开启。可以随时在扩展里结束。',
    }),
    card({
      id:'voice-preview-engine', question:'怎么把 CosyVoice 3 设成默认聊天语音？', title:'选择 QQ 聊天使用的引擎和参考音',
      page:'voice', pageTitle:'声音实验室', scope:'QQ 聊天语音和本机试听',
      aliases:['如何放弃试听修改','试听会换掉 QQ 的声音吗','哪里换 TTS 引擎','怎么切换 CosyVoice 3 和 GPT-SoVITS','只有一个语音引擎需要设默认吗','换默认试听引擎会影响 QQ 语音吗','怎么把 CosyVoice 3 设成默认试听引擎？','怎么设默认语音引擎','我接了两个语音引擎怎么选','QQ 怎么用刚试听的音色','怎么把新的参考音用在私聊'],
      searchTerms:['默认试听引擎','默认语音引擎','切换语音引擎','两个引擎','QQ 语音引擎','默认聊天语音'],
      controls:{engine:id('voice-engine','试听引擎'),ref:id('voice-reference','参考音'),discard:id('voice-discard','放弃试听修改'),save:id('voice-default','设为默认聊天语音'),refresh:id('voice-lab-refresh','重新检查')},landing:'engine',
      explanation:'顶部显示「QQ 聊天用声」和「这次试听」。在{engine}和{ref}里试选，点{discard}可清空试听并恢复原选择。',
      steps:['打开「声音实验室」，刚配置好引擎时可点{refresh}。只有一种可用时，列表会自动选中。','选择{engine}和{ref}，点{save}立即保存。声音实验室顶部会显示 QQ 聊天实际选用的引擎和参考音。'],
      note:'临时选择和试听只影响这次预览。设为默认只保存引擎和参考音，放弃试听不会撤销已保存的设置。唱歌沿用歌声引擎和自己的音色设置。',
    }),
    card({
      id:'voice-cosy-setup', question:'怎么自己接入 CosyVoice 3？', title:'配置本机引擎与录音文件',
      page:'voice', pageTitle:'声音实验室', scope:'本机语音引擎配置',
      aliases:['语音引擎接入与参考音管理','声音引擎接入在哪里','音源文件夹在哪里选','有好多条录音怎么加','参考音的标签是文件夹名吗','怎么导入多个音源文件','QQ 语音为什么这么慢','语音怎样用显卡加速','怎么设置 CosyVoice 3 的安装路径','参考音能用 MP3 吗','如何查看参考音的实际文件路径','我的参考音要放在哪里','IndexTTS 2.5 怎么接入 QQ','如何安装 IndexTTS 2.5'],
      searchTerms:['添加参考音','音源文件夹','参考音路径','录音文件','多个参考音','录音别名','引擎位置','导入音源'],
      controls:{open:id('voice-setup-summary','语音引擎接入与参考音管理'),save:id('voice-save-engine','保存引擎位置'),indexSave:id('voice-save-index','保存 IndexTTS 位置'),files:id('voice-pick-files','选择录音文件'),folder:id('voice-pick-folder','从文件夹挑选'),add:id('voice-add-refs','添加勾选的录音')},landing:'open',
      explanation:'展开{open}，就可以设置 CosyVoice 3 或 IndexTTS 2.5 的安装路径和参考音。录音名称默认取自文件名，清单里也能看到实际路径。GPT-SoVITS 的本机 TTS 服务与语音档在部署配置中设置。',
      steps:['在{open}填写 Python 解释器、CosyVoice 源码和模型权重的位置，想随可用显存切换时，在计算设备选「自动」，点{save}。聊天会提前加载模型，空闲两分钟自动释放。选用 CosyVoice 时，一键唤醒会保留语音识别，只加载当前聊天所需的合成引擎。','用 IndexTTS 2.5 时，在同名区域选择安装了 CUDA 版 PyTorch 的 Python、2.5 源码和完整权重目录，点{indexSave}。','点{files}多选录音，或点{folder}查看这一层目录的候选。勾选需要的条目，填上可选别名，再点{add}。','回到上方选择其中一条参考音试听。长录音请先截取 1–30 秒干净人声。'],
      note:'WAV 可以直接登记，MP3 和 FLAC 由本机 FFmpeg 转为 WAV。原始文件路径仅在本机管理清单中显示。每次合成使用选中的一条录音。',
    }),
    card({
      id:'voice-preview-language', question:'能用日语参考音念中文台词吗？', title:'用参考音试听不同语言',
      page:'voice', pageTitle:'声音实验室', scope:'本机声音实验室的单次试听',
      aliases:['怎么用 CosyVoice 3 说英语','哪里可以试听日语','能用中文参考音说英语吗','怎么切换试听的参考音','台词语言和参考音语言必须一样吗','台词会自动翻译吗','怎么让语音用日文朗读','可以根据上下文自动说英语吗','能让她这次用日语回答吗'],
      searchTerms:['目标语言','台词语言','参考音语言','中文参考音','日语参考音','英语试听','日文台词','跨语言试听','英文朗读'],
      controls:{engine:id('voice-engine','试听引擎'),ref:id('voice-reference','参考音'),language:id('voice-language','台词语言'),text:id('voice-text','试听台词'),preview:id('voice-preview','生成并试听')},landing:'language',
      explanation:'可以。{ref}决定音色，{language}默认自动判断台词，也能手选中文、日语或英语。QQ 聊天可以直接说“这句用日语回答”；英文对话可以沿用英语，通常用中文。',
      steps:['在{engine}选本次引擎，在{ref}选一条参考音。','在{text}填写目标语言的原文。让{language}自动判断，或指定语言后点{preview}。'],
      note:'试听台词按原文朗读。手选语言可消除短句的发音歧义，切换只作用于这次试听。要试听译文时请先填入译文。',
    }),
    card({
      id:'voice-reference-prewarm', question:'一键唤醒后，为什么第一条语音有时还要等？', title:'了解默认聊天语音的首次准备',
      page:'voice', pageTitle:'声音实验室', scope:'接入参考音预热的本机 GPT-SoVITS 默认 P 档',
      aliases:['语音服务已就绪，为什么第一句还慢','参考音预热要手动开吗','换了参考音，第一句还会用旧声音吗','一键唤醒要等语音预热吗'],
      searchTerms:['参考音预热','语音预热','首句语音','第一条语音','换了参考音'],
      controls:{engine:id('voice-engine','试听引擎'),style:{...id('voice-style','试听语气'),options:{warm:'温暖 · 自然日常'}},ref:id('voice-reference','参考音'),preview:id('voice-preview','生成并试听')}, landing:'engine',
      explanation:'一键唤醒照常确认语音服务就绪。使用支持预热的本机引擎时，服务就绪后会在空闲且显存足够时提前准备默认 P 档的参考音。命中缓存能省下准备这段参考音的时间，收到台词后仍要合成整句话。',
      steps:['要试听默认 P 档，在{engine}选 GPT-SoVITS、{ref}选「跟随所选语气」，再在{style}选「温暖 · 自然日常」，填写中文台词后点{preview}。'],
      note:'预热自动进行。引擎正在合成或显存不足时会跳过。参考音换了会按新素材重新准备，第一次开口可能仍要等一会儿。',
    }),
    card({
      id:'chat-voice', question:'调节语音在哪？', title:'调整聊天语音', page:'voice', pageTitle:'声音实验室', scope:'聊天语音',
      controls:{
        start:id('voice-start','启动语音'), enable:setting('voiceEnabled','启用语音回复'), chance:setting('voiceChance','普通聊天偶尔用语音'),
        speed:id('voice-preview-speed','试听语速'), chatPrefs:id('voice-chat-settings-hint','聊天语音设置'), listen:setting('asrEnabled','识别收到的语音'), save:sharedSave,
        style:id('voice-style','试听语气'), preview:id('voice-preview','生成并试听'),
      }, landing:'enable',
      steps:[
        '在语音偏好里用{enable}开关控制聊天语音。语音合成未就绪时可点{start}。CosyVoice 3 和 IndexTTS 2.5 会用当前参考音试合成一句；空闲释放后，下次语音会按需唤醒。自动档会避开繁忙的 GPU，CPU 合成仍需系统内存。三种引擎都可调{speed}。试听语气随引擎和参考音显示。到{chatPrefs}调整当前默认引擎的聊天语速与语气，改完点{save}。普通聊天和主动开口都可以偶尔发语音，调{chance}选择概率。设为零仍可明确要求语音。',
        '刚要了两种语言的语音，只收到其中一条时，可以接着问“中文的呢”。想读文字就说“这次只回文字”。需要角色听懂发来的录音时，打开{listen}。改完点{save}。',
      ],
      explanation:'选好引擎与参考音，再调{speed}与可用的{style}。试听只影响当前这一句。想更常收到语音，调{chance}，改好再点{save}。',
      note:'本机接好 GPT-SoVITS 后，可在试听区选它、调整{style}并点{preview}。聊天偏好会保存在这次安装的管理目录，等运行中的 DSH 读取设置。',
    }),
    card({
      id:'music-workbench', question:'怎么播放音乐或请角色唱歌？', title:'打开音乐工作台', page:'voice', pageTitle:'声音实验室', scope:'本机曲库、原录音播放和角色翻唱',
      aliases:['音乐工作台在哪','怎么设置曲库','哪里播放原录音','怎么合成角色翻唱','在 QQ 点歌怎么设置','能让角色唱整首歌吗'],
      searchTerms:['音乐工作台','曲库','原录音','角色翻唱','QQ 点唱','唱整首'],
      controls:{lab:id('jukebox-heading','音乐工作台'),play:id('jukebox-play-mode','播放原录音'),sing:id('jukebox-sing-mode','合成角色翻唱'),check:id('song-check-engine','检查并准备歌声引擎')}, landing:'lab',
      explanation:'在{lab}展开曲库设置，选存放录音的本地目录并保存。选择录音后点{play}或{sing}。前者需要 FFmpeg，翻唱还需要分轨与 Seed-VC。',
      steps:['在{lab}设置本地曲库目录，按需开启联网查歌或 QQ 点唱。','先查到要用的录音，再选{play}或{sing}。初次翻唱可用{check}确认模型配置。'],
      note:'原录音在控制台播放；在 QQ 点唱时，角色走翻唱与语音投递。引擎和自己的参考音需按随包依赖手册配置。',
    }),
    card({
      id:'music-accounts', question:'怎么连接网易云或核对 QQ 音乐账号？', title:'打开音乐账号', page:'voice', pageTitle:'声音实验室', scope:'本机维护者的音乐平台账号',
      aliases:['在哪里扫码连接网易云','怎么检查 QQ 音乐登录','音乐账号在哪里','怎么断开网易云'],
      searchTerms:['音乐账号','网易云登录','网易云扫码','QQ 音乐登录','核对音乐账号','断开网易云'],
      controls:{accounts:id('music-accounts-title','音乐账号'),net:id('music-account-netease-start','扫码连接'),web:id('music-web-open','打开官网登录窗口')}, landing:'accounts',
      explanation:'在{accounts}可选择网易云的{net}，或从 QQ 音乐的{web}核对网页版登录状态。网易云二维码需要先安装本机的二维码依赖。',
      steps:['在{accounts}选择账号，按所选平台的提示在手机或官方页面完成登录。','网易云可检查或断开连接。QQ 音乐在独立官网窗口登录后，回控制台点击「检查网页登录」。'],
      note:'QQ 音乐网页登录只用于核对账号；网易云权限取决于账号和所选版本。控制台问答、聊天和发行包都不会获得账号凭据。',
    }),
    card({
      id:'guide-appearance', question:'怎么关闭向导的鼠标跟随？', title:'切换向导外观', page:'global', pageTitle:'全局设置', scope:'本浏览器中的控制台',
      capability:'有。把鼠标移到我附近，本机角色的眼睛会看向指针，头也会轻轻偏一点。想移动本机角色，可以按住拖动。书签伙伴只有眼睛跟随。触屏、静态书签和减少动态效果模式下，眼睛不会跟着动。',
      placement:'角色停在你放好的位置。鼠标经过时，眼睛会跟着看。要移动人物，可以按住她拖到控制台内的其他位置。',
      enable:'到「全局设置 → 控制台外观 → 向导外观」查看可用形象。带角色美术的版本可以选择「本机角色」，显示随包的动态角色或这台电脑安装的外观。把鼠标移近人物就能看到跟随效果。',
      disable:'到「全局设置」的「向导外观」选「静态书签」，双眼就会停止跟随。这一项选好立即生效，点书签仍能提问。',
      troubleshooting:'先把鼠标移到向导身边。只有控制台在前台、没有弹出的模态对话框时才会跟随。若双眼仍没动，看看「向导外观」是否选了静态书签、系统是否开启减少动态效果，或本机角色是否正在显示静态原画。',
      privacy:'向导在本页用鼠标相对形象的位置计算眼睛的方向。移动轨迹只用于当前动画，既不会保存，也不会发到 QQ 群或交给模型。',
      controls:{mode:{...id('companion-skin-mode','向导外观'),options:{book:'书签伙伴',static:'静态书签',private:'本机角色'}}}, landing:'mode',
      steps:['在「控制台外观」找到{mode}。有角色美术时可选「本机角色」，也可以选「书签伙伴」。选「静态书签」可关闭指针跟随。系统开启减少动态效果后，本机角色用原画显示。'],
      explanation:'带角色美术的安装包会在首次打开时显示动态人物，书签版默认显示书签伙伴。选「本机角色」会优先显示这台电脑单独安装的外观。动画由浏览器绘制，无法启用 WebGL 时显示角色原画。选好后立即生效，这个浏览器会记住选择。打开页面即可看到向导，点她打开问答，收起后她仍在。想暂时隐藏，在问答里点「隐藏悬浮入口」；顶栏「显示使用向导」可叫回她。每种外观都能用鼠标或键盘打开问答、跳转到设置。',
      note:'跟随只在前台使用鼠标并靠近向导时启动。若双眼没动，检查是否选了静态书签、系统是否开启减少动态效果，以及是否有对话框挡住控制台。',
    }),
    card({
      id:'guide-history',question:'控制台向导的问答记录怎么放大？',title:'查看本次问答并调整窗口大小',page:'guide',pageTitle:'控制台使用向导',scope:'本次打开的控制台向导',
      aliases:['控制台的问答记录在哪','怎么放大控制台聊天框','怎么回看刚刚问向导的问题','向导窗口太小','向导的历史对话能看几轮','控制台回复气泡能双击吗'],
      searchTerms:['问答记录','向导窗口','控制台聊天框','控制台向导的记录','向导的历史对话'],
      controls:{history:{...id('companion-guide-review','问答记录'),surface:'guide'}},landing:'history',
      explanation:'点向导下方的{history}，最近四轮提问和回复会分成左右气泡。记录窗右上角的 ⤢ 可以切换大小，也可以按住拖动。',
      steps:['点向导下方的{history}，也可以双击最近回复的正文。','点右上角的 ⤢ 切换大小。用键盘时，按 Tab 选中它，再用方向键微调。','点「回到浮窗」或按 Esc，可带着输入草稿回到原来的窗口。'],
      note:'关闭向导或连续十分钟没有操作，问答会清空。这里的内容只供本次查看。',
    }),
    card({
      id:'guide-idle-play',question:'控制台的小人发呆时会自己玩吗？',title:'查看角色的待机小动作',page:'global',pageTitle:'全局设置',scope:'支持待机动作的本机角色',
      aliases:['为什么桌宠一直没做待机动作','怎么关闭角色的待机动作','她什么时候会把铁碗顶在头上','小人空闲时会自娱自乐吗'],
      searchTerms:['待机动作','待机小动作','自娱自乐','顶碗','铁碗顶在头上'],
      controls:{mode:id('companion-skin-mode','向导外观')},landing:'mode',
      steps:['在{mode}选择带待机动作的「本机角色」，收起输入框，把控制台留在前台。闲下来后，她偶尔会自己玩一会儿。','想让控制台向导保持静止，在同一位置选择「静态书签」，立即生效。'],
      explanation:'装有待机动作的本机角色在前台闲下来时，偶尔会自己玩一会儿。你点她或开始拖动，就能立即接手。换成「静态书签」可关闭控制台里的动态外观。',
      note:'具体动作取决于安装的形象。在已授权的陪读页显示伙伴时也可能看到。切到后台或启用系统的减少动态效果，会暂停待机表演。它只是外观动画，不占用主动聊天机会，也不写入生活记录。',
    }),
    card({
      id:'guide-expressions',question:'控制台的小人怎么拖动？',title:'移动控制台角色和查看表情',page:'global',pageTitle:'全局设置',scope:'本浏览器的控制台向导',
      aliases:['能把控制台的小人挪个位置吗','控制台角色能拖吗','打字时小人是什么表情','为什么我一打字她就傻笑','控制台的角色怎么换表情','拖动时为什么会眯眼','什么时候会露出苦脸','为什么有时眼里有泪花','小人什么时候会露出哭哭脸'],
      searchTerms:['拖动控制台角色','控制台小人','向导表情','打字傻笑','拖动眯眼','苦脸','哭哭脸','含泪表情'],
      controls:{mode:id('companion-skin-mode','向导外观')},landing:'mode',
      steps:['在{mode}选装有表情的「本机角色」。按住人物拖动，看到 >A< 就可以移位，松手即可放下。','轻点人物，在脚边打字会看到傻笑。遇到答不出的问题时，会露出委屈的表情。'],
      explanation:'按住控制台角色就能拖动，拖起来会露出 >A< 的表情。轻点打开输入框，你打字时她会傻笑。装有这组表情的本机角色还会开心地笑，遇到困难时也会露出委屈的神情。',
      note:'输入时的傻笑表示她在等你写完，停笔后就会恢复。遇到明确困难才会露出委屈的表情，例如眼里带着泪花。具体画法取决于本机外观。拖动、打字都不会改变角色的日常心情。',
    }),
    card({
      id:'web-companion',question:'怎么让角色出现在正在陪读的网页上？',title:'在陪读标签页显示角色',page:'global',pageTitle:'全局设置',scope:'本次授权的浏览器标签页',
      aliases:['网页上显示悬浮伙伴','在贴吧上显示陪读角色','能在网页里直接和角色聊天吗','网页悬浮入口会进截图吗','陪读换页伙伴会跟过去吗','扩展里说的话回 QQ 还记得吗','怎么把陪读的主动发言放在扩展面板'],
      searchTerms:['网页伙伴','网页悬浮','悬浮入口','页内角色','网页里的桌宠','陪读伙伴','在网页里聊天'],
      controls:{share:setting('browserShareEnabled','允许本人选页共享'),preview:popup('read-view','准备陪读当前页'),overlay:popup('live-overlay','在网页显示陪读伙伴'),start:popup('live-start','开始连续陪读'),send:popup('panel-send','发送'),outlet:popup('live-chat-target','主动发言位置')},landing:'share',
      explanation:'开始陪读后，点一下网页角色，在她脚边输入问题，也可以去扩展面板「聊聊这一页」。你亲口说的偏好等，按原规则保存成功后，回 QQ 也能接上。停止共享会收起网页文字、截图和临时问答。',
      capability:'可以在已授权的扩展面板聊当前页，也能回本人 QQ 私聊接着聊。面板实际显示后才确认送达。符合原规则的本人自述可进入记忆，停止共享后本页截图和临时问答收起。',
      steps:['在控制台启用{share}并保存，到要看的标签页打开扩展，点{preview}。','按需勾选{overlay}。允许本次主动开口时，可以在{outlet}选本人 QQ 私聊或这个面板。点{start}。','点一下网页角色就能输入，也可以在工具栏面板输入并点{send}。'],
      note:'同标签同网站换页会更换本页对话。切标签、跨站或停止会结束共享。截图时伙伴会短暂隐去，介意闪动可只收起伙伴，继续图文陪读。',
    }),
    card({
      id:'web-companion-gestures',question:'网页上的角色怎么拖动？',title:'移动网页伙伴和回顾本页对话',page:'global',pageTitle:'全局设置',scope:'正在陪读的网页',
      aliases:['怎么回顾陪读聊天记录','网页角色的设置怎么打开','双击陪读气泡有什么用','怎么把网页上的小人拖到另一边','怎么打开网页角色下面的输入框','怎样放大网页陪读聊天框','网页聊天记录在哪里','如何缩放扩展里的聊天记录'],
      searchTerms:['拖动网页角色','双击气泡','回顾陪读聊天','右键角色','页内输入框','网页聊天记录','放大网页聊天框','陪读聊天框'],
      controls:{share:setting('browserShareEnabled','允许本人选页共享'),overlay:popup('live-overlay','在网页显示陪读伙伴'),history:popup('history-toggle','聊天记录')},landing:'share',
      steps:['在已授权的网页启用{overlay}。轻点人物打开输入框，按住拖动可以换位置，右键可打开设置。','在输入框旁或工具栏扩展里点{history}，也可以双击最近的回复。记录会在单独的窗口里按人分行。','点 ＋ 或 − 可调节聊天框大小，共四档。点记录窗右上角的 × 或按 Esc，回到输入框。'],
      explanation:'轻点网页角色可以提问，按住拖动可以移位。要回看就点{history}或双击最近回复。独立的记录窗可以用 ＋ 和 − 缩放。',
      note:'回顾只显示本次共享页最近六轮已确认显示的对话。换页或停止共享后，旧页记录就会收起。浏览器记住窗口大小，已按原规则保存的本人偏好仍可在 QQ 私聊中使用。',
    }),
    card({
      id:'guide-meal',question:'角色吃饭的时候悬浮向导会做什么？',title:'查看控制台角色的用餐动作',page:'global',pageTitle:'全局设置',scope:'控制台已安装并支持用餐动作的本机角色',
      aliases:['控制台的小人会吃饭吗','她什么时候会端碗吃饭','为什么到饭点了还没看见她吃饭','让悬浮角色跟着生活日程吃饭'],
      searchTerms:['吃饭动作','端碗','向导吃饭','用餐动作','饭点动作','小人吃饭'],
      controls:{mode:id('companion-skin-mode','向导外观')},landing:'mode',
      explanation:'在控制台选「本机角色」后，如果在线生活记录确认角色正在用餐，支持这个动作的形象会自己端碗吃饭。饭点结束后回到待机。',
      steps:['在{mode}选已安装的「本机角色」。回到前台，等本轮在线状态更新就能看见相应动作。'],
      note:'仅有用餐计划、已经错过饭点、离线、系统开启减少动态效果或当前使用静态原画时，都不会播放用餐动作。',
    }),
    ...(globalThis.CompanionTopics ?? []).map(card),
  ];
  const settings = globalThis.CompanionSettingTopics ?? [];
  const byId = new Map([...entries,...settings].map(entry => [entry.id, entry]));
  const get = id => byId.get(id);

  // Topic terms establish relevance. Scope terms alone cannot turn an
  // unrelated question about e.g. a group or an account into a how-to.
  const topics = [
    {name:'proactive', terms:['主动','开口','找我聊天','来找我','找我说话','来和我聊','找我聊','多说几句','不说话','不发消息','发言频率','发消息的频率'],
      aliases:['让角色经常来找我说说话','让她在这群多说几句','为什么所有群聊都很安静','每小时能发言几次']},
    {name:'create-reminder', terms:['提醒','手账','定闹钟','叫我起床','定时叫我','到点叫我','周历建单'],
      aliases:['想建一条每周重复的提醒','在日历上定个闹钟','请每天早上叫我起床']},
    {name:'start-reading', terms:['陪读','共读','陪看','一起看网页','一起看画面','一起看这页','共享页面','共享网页','选页共享','分享标签页'],
      aliases:['想让角色陪我读网页','让她跟我一起看浏览器里的页面','怎么分享正在看的网页']},
    {name:'chat-voice', terms:['聊天语音','语音','语速','声音设置','声音偏好','声音实验室','调声音','调节声音','用声音回答','tts'],
      aliases:['让她说话慢一点','说话能不能快一些','说得太快了想调慢一点','调一下她的声音','CosyVoice 怎么调语气和语速','IndexTTS 怎么调速','怎么调说话的快慢','中文的呢怎么让她补发语音','主动说话能不能发语音','语音合成一直未就绪','CosyVoice 怎么启动语音合成','答应念的那句怎么补发','追问另一种语言的语音怎么发']},
    {name:'guide-appearance', terms:['向导外观','向导皮肤','向导的皮肤','本机角色外观','静态书签','书签伙伴','鼠标跟随','跟着鼠标','跟随鼠标','减少动态效果','指针跟随','光标跟随'],
      aliases:['怎么更换使用向导的外观','想让向导别跟着鼠标动','让向导的眼睛别再追着我的鼠标了','鼠标靠近你会看过来吗','你的眼睛会跟着我的光标移动吗','你会跟着我的鼠标走吗','能跟着指针动吗','眼睛会追着鼠标看吗','光标移动的时候会跟着看吗','整个小人会跟着鼠标跑吗','鼠标跟随为什么没反应','鼠标跟随没有反应','怎么显示随包的动态角色','安装后怎么打开控制台的小人','控制台的动态向导需要安装 Live2D 吗']},
  ];
  const scopes = {
    'target-frequency':['找我','理我','单独','只对','我这个','指定','这个群','这群','某个群','对这个对象','某个人','某个朋友','调我'],
    'global-proactive':['所有','全局','全都','都不','都没','总开关','总控','每小时','全体','各个群','任何群','静默时段','全部'],
  };
  // The registered instructions describe only the supported operations.
  const otherIntents = {
    'create-reminder':['删除','取消','暂停','恢复','改期','没收到','没有收到','没有发','重复发'],
    'start-reading':['退出','结束','停止','撤销','关闭','截图太旧','看不到','没有截图'],
    'chat-voice':['唱歌','翻唱','歌声','点歌','识曲','音乐播放','放音乐','歌曲','麦克风','音量','音源','训练','声库'],
    'song-cover':['语速','音量','声音在哪调','音高怎么调'],
  };
  const followUps = {
    where:['在哪里','在哪','在哪儿','去哪里','去哪里调','在哪设置','从哪里进','点哪里','点哪个'],
    steps:['怎么保存','之后呢','下一步呢','怎么操作','怎么开','怎么开启','怎么关','怎么关闭','怎么关掉'],
    note:['会马上生效吗','何时生效','什么时候生效','有什么限制'],scope:['对谁生效','对谁有效','适用范围呢'],
  };
  const normalize = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
  const fields = settings.map(entry=>({
    entry,label:normalize(entry.title),key:normalize(entry.settingKey),
    procedure:entries.find(card=>card.target.setting===entry.settingKey),
  }));
  const grams = s => new Set(Array.from({length:Math.max(0,s.length-1)}, (_, i) => s.slice(i,i+2)));
  // Remove conversational framing before comparing subjects. "怎么更换使用向导的"
  // on its own says nothing about whether the question concerns a skin or a database.
  const subject = text => normalize(text).replace(/^(?:那(?:么)?)?我(?:想要|想|要)|^什么是/,'')
    .replace(/^(?:你|向导|角色)?(?:有没有|有)|(?:的?功能)?[吗呢呀么]$|怎么(?:样)?|为什么|如何|在哪里|在哪儿?|哪里|设置|调节|调整|更换|能不能|可不可以|会不会|是不是|可以|是否|请问|我想|请帮我|我希望|帮我|使用|(?:你|她|它|我)的|一起|(?:你|她)能/g,'');
  const segmenter = typeof Intl.Segmenter==='function' && new Intl.Segmenter('zh',{granularity:'word'});
  const words = text => segmenter ? new Set([...segmenter.segment(normalize(text))].filter(w=>w.isWordLike && w.segment.length>1).map(w=>w.segment)) : new Set();
  const lexicon = entries.map(entry => {
    const topic = topics.find(t => t.name === (scopes[entry.id] ? 'proactive' : entry.id));
    const labels = entry.controls.filter(c => c.setting).map(c => c.label);
    const terms = [...(topic?.terms ?? entry.searchTerms ?? []), ...labels].map(normalize).filter(Boolean);
    const phrases = [entry.question,entry.title,...(topic?.aliases ?? []),...(entry.aliases ?? [])].map(subject).filter(Boolean);
    const examples = phrases.map(text=>({text,parts:grams(text)}));
    const pieces = new Set([...terms,...phrases,entry.explanation,entry.note].flatMap(text=>[...grams(subject(text))]));
    const vocabulary = new Set([...terms,...phrases].flatMap(text=>[...words(text)]));
    return {entry,terms,examples,pieces,vocabulary};
  });
  const frequency = new Map();
  for (const {vocabulary} of lexicon) {
    for (const word of vocabulary) frequency.set(word,(frequency.get(word)??0)+1);
  }
  const weight = word => Math.log((1+entries.length)/(1+(frequency.get(word)??0)));
  function commonParts(a,b) {
    let count = 0;
    for (const piece of a) if (b.has(piece)) count++;
    return count;
  }

  function scored(query, view) {
    const core = subject(query);
    const parts = grams(core);
    const concepts = [...words(core)];
    const totalWeight = concepts.reduce((sum,word)=>sum+weight(word),0);
    const scopeIds = Object.keys(scopes).filter(id => scopes[id].some(term => query.includes(term)));
    if (!scopeIds.length && /私聊|好友/.test(query)) scopeIds.push('target-frequency');
    const scores = [];
    for (const {entry,terms,examples,pieces,vocabulary} of lexicon) {
      if (scopes[entry.id] && scopeIds.length && !scopeIds.includes(entry.id)) continue;
      if (otherIntents[entry.id]?.some(term => query.includes(term))) continue;
      const anchor = Math.max(0,...terms.filter(term => query.includes(term)).map(term=>term.length));
      let similarity = 0;
      for (const example of examples) {
        if (core && core === example.text) { similarity = 1; break; }
        const n = commonParts(parts,example.parts);
        if (n>=2) similarity = Math.max(similarity,2*n/(parts.size+example.parts.size));
      }
      const coverage = commonParts(parts,pieces) / Math.max(1,parts.size);
      const hits = concepts.filter(word=>vocabulary.has(word));
      const wordCoverage = hits.reduce((sum,word)=>sum+weight(word),0) / Math.max(1,totalWeight);
      if (!anchor && similarity<0.26 && !hits.some(word=>frequency.get(word)<=4)) continue;
      // Short generic fragments may suggest a candidate to the language model.
      // Only a supported subject or a close paraphrase can choose an offline answer.
      const matches = terms.filter(t => query.includes(t));
      const multipleAnchors = new Set(matches.filter(t => !matches.some(long => long!==t && long.includes(t)))).size>=2;
      const coverageNeeded = entry.capability ? 0.65 : 0.42;
      const confident = similarity>=0.67 || (anchor>=2 && coverage>=coverageNeeded) || (multipleAnchors && (coverage>=0.35 || parts.size<=14)) ||
        (hits.length>=2 && wordCoverage>=0.72 && coverage>=0.44) ||
        (scopes[entry.id] && anchor>=2 && scopeIds.includes(entry.id));
      const score = (similarity===1 ? 4 : 0) + Math.min(6,anchor)*0.19 + similarity*1.4 + coverage + wordCoverage*0.5 + (view===entry.page ? 0.025 : 0);
      scores.push({entry,confident,score});
    }
    return scores.sort((a,b)=>b.score-a.score);
  }
  const cleanQuestion = question => normalize(String(question ?? '').slice(0,300));
  // A quoted caption or key identifies a field; it does not imply that any
  // arbitrary request involving that field (e.g. exporting it) is supported.
  function mentionedFields(query) {
    const identifiers = new Set(query.match(/[a-z0-9]+/g));
    return fields.flatMap(field=>{
      const key = identifiers.has(field.key);
      const token = key ? field.key : field.label;
      if (!token || !query.includes(token)) return [];
      const rest = query.replace(token,'').replace(/^(?:那(?:么)?|请问|我想(?:知道|问问)?|能告诉我)|这个(?:设置|字段|参数|选项)|这(?:项|个)|(?:吗|呢|啊|呀)$/g,'').replace(/^的/,'');
      let focus;
      if (/^(?:(?:要|该|应该|可以|得)?(?:去|到|从|在)?哪(?:里|儿|一页|个页面|个菜单)?(?:能|可以)?(?:找|看|改|调整|设置|调|进|打开|查看)?|入口(?:在哪里|在哪)?)$/.test(rest)) focus='where';
      else if (/^(?:它|是)?(?:对谁(?:生效|有效)?|影响(?:谁|哪些(?:人|会话|聊天|功能))|适用(?:范围|于谁)|作用范围)(?:是(?:什么|哪里))?$/.test(rest)) focus='scope';
      else if (/^(?:(?:怎么|怎样|如何)?(?:来)?(?:调节|调整|调高|调低|提高|降低|调|设置|配置|更改|修改|保存|打开|开启|关掉|关闭)|(?:怎么|如何)用)$/.test(rest)) focus='steps';
      else if (/^(?:这|它)?(?:是什么(?:意思|含义|作用)?|有(?:什么|啥)用|是什么意思|什么是|有何作用|怎么理解|能做什么|说明|含义|的意思|有什么影响|是干(?:嘛|什么)的)?$/.test(rest)) focus='overview';
      return [{...field,keyMention:key,focus}];
    }).sort((a,b)=>Number(!!b.focus)-Number(!!a.focus) || b.label.length-a.label.length);
  }
  function preferredField({entry,procedure,keyMention,focus}) {
    // For an exact technical key, or a question about meaning/scope, quote
    // the field's own documentation. Keep a verified multi-step procedure
    // when its landing control is exactly the requested control.
    return (!keyMention && ['steps','where'].includes(focus) && procedure) || entry;
  }
  function focusFor(query,entry) {
    if (/在哪|哪里|入口|哪一页|哪个页面/.test(query)) return 'where';
    if (/为什么|为何|怎么回事|限制|不生效|没生效|没(?:有)?反应|何时生效|什么时候生效/.test(query)) return 'note';
    if (entry.capability && /鼠标|指针|光标|视线|眼睛/.test(query) &&
        /吗|么|有没|能否|能不能|会不会|是否/.test(query) &&
        !/怎么|如何|关闭|关掉|开启|关了|停止|别再|取消|设置|切换/.test(query)) return 'capability';
    if (/对谁|哪些人|适用范围/.test(query)) return 'scope';
    if (/怎么|如何|步骤|关闭|开启|打开|保存|调整|调节|切换|别跟着/.test(query)) return 'steps';
    return 'overview';
  }
  // The same appearance card answers several different questions. Bind the
  // user's requested result to a verified fact, including short follow-ups.
  function appearanceFact(query,prior) {
    const pointer = /鼠标|光标|指针/.test(query);
    const tracking = /跟随|跟着|跟我|跟鼠标|跟指针|跟光标|追着|看向|看过来|看着我|眼睛.*动|跑|走过来/.test(query);
    const previous = prior?.id==='guide-appearance';
    const reference = previous && /^(?:那|然后|它|你)|^(为什么|为啥)不动/.test(query);
    const followUp = reference && /^(?:那(?:么)?|然后)?(?:我(?:要|想)?|它|你)?(?:得|要|是|应该)?(?:怎么|如何|可以|能)?(?:打开|开启|启用|恢复|关掉|关闭|关上|停用|取消)(?:它|这个|跟随)?(?:呢|啊|吗)?$/.test(query);
    const feature = pointer && tracking || followUp || (reference && /^(?:那(?:么)?)?(?:它|你)?(?:为啥|为什么|怎么)(?:还|一直|都)?(?:不动|没(?:有)?反应|不跟随)(?:呢|啊|了)?$/.test(query));
    if (feature) {
      if (/在哪|哪里|入口/.test(query)) return 'where';
      if (/会.{0,6}(?:发给|发到|发群|上传|记下|保存)|隐私|轨迹会/.test(query)) return 'privacy';
      if (/没(?:有)?反应|不动|不跟随|不再跟|失灵/.test(query)) return 'troubleshooting';
      if (/关掉|关闭|关上|停用|取消|别.{0,4}跟/.test(query)) return 'disable';
      if (/打开|开启|启用|恢复/.test(query)) return 'enable';
    }
    if ((reference || pointer) && /桌面|整个(?:人|小人|角色|形象)|整个人物/.test(query) && /跟|跑|走/.test(query)) return 'placement';
    // A supported movement and its actor/object must both be present. An
    // arbitrary action involving a mouse (e.g. drawing) has no such evidence.
    const asksMotion = /(?:有|支持)(?:鼠标|光标|指针)跟随(?:的?(?:功能|效果))?(?:吗|么|呢)?$|(?:会|能|可以)(?:不会|不能)?(?:随着|跟(?:随|着)?|追着)(?:我(?:的)?)?(?:鼠标|指针|光标).{0,5}(?:动|走|跑|看)(?:吗|么|呢)?$|(?:会|能|可以)(?:跟着)?(?:看过来|看着我|动)(?:吗|么|呢)?$/;
    if (pointer && tracking && asksMotion.test(query)) return 'capability';
  }
  function rank(question,{view,previousId,roleName,limit=5}={}) {
    const query = namedQuestion(cleanQuestion(question),roleName);
    const named = mentionedFields(query);
    const rows = [...named.map(preferredField),...named.map(f=>f.entry),...scored(query,view).map(c=>c.entry)];
    const previous = get(previousId);
    if (previous && continuationFocus(query,previous)) rows.unshift(previous);
    return [...new Set(rows)].slice(0,Math.min(6,Math.max(0,limit)));
  }
  function namedQuestion(query,roleName) {
    const name = cleanQuestion(roleName);
    return name.length>=2 && name.length<=30 ? query.replaceAll(name,'角色') : query;
  }
  function continuationFocus(query,entry) {
    const continuation = query.replace(/^(?:那(?:么)?|然后|所以)/,'');
    for (const [focus,phrases] of Object.entries(followUps)) {
      if (!phrases.includes(continuation)) continue;
      // An unrelated procedure cannot become a follow-up merely by prefixing "那".
      if (/怎么(?:关|开)/.test(continuation) && !entry.steps.some(s=>/开启|停用|关闭|开关|打开/.test(s))) return;
      return focus;
    }
  }
  function overviewScope(query) {
    const subject = '(?:你|你们|向导|控制台向导|这个向导|插件|这个插件|控制台|这个控制台)';
    const ability = '(?:有(?:些|哪些|什么)功能|(?:可以|能|会)(?:帮我)?(?:干(?:啥|嘛)|(?:干|做|回答|解释|教我)(?:什么|哪些问题))|会什么|有什么用)';
    const overview = new RegExp('^'+subject+'(?:都|还|具体|到底)?'+ability+'(?:吗|呢|啊)?$');
    const topics = /^(?:你|向导)?(?:只|就|只能|只会)(?:能|会)?回答(?:这|那)?几个(?:固定|预设)?问题(?:吗|么)?$/;
    if (overview.test(query)||topics.test(query)||/^(?:我想)?(?:了解|看看)(?:你|向导|插件)的(?:能力|功能)$/.test(query))
      return query.includes('插件') ? 'plugin' : 'guide';
  }
  function search(question,{view,previousId,roleName}={}) {
    const query = namedQuestion(cleanQuestion(question),roleName);
    const result = (status,items=[],focus='overview') => ({status,items,focus});
    if (!query) return result('unknown');
    const prior=get(previousId);
    const scope = overviewScope(query);
    if (scope) return {...result('overview'),scope};
    // A compound request can have two independent answers. Assess its two parts
    // separately so a long exact match cannot hide the shorter second request.
    const clauses = query.split(/并且|然后再|另外|同时|并(?=开|建|调|关|查)/).filter(Boolean);
    if (clauses.length>1) {
      const ids = new Set(clauses.flatMap(part=>scored(part,view).filter(c=>c.confident).slice(0,1).map(c=>c.entry.id)));
      if (ids.size>1) return result('ambiguous',[...ids].map(get));
    }
    const named=mentionedFields(query);
    const explicit=named.filter(field=>field.focus);
    if (explicit.length===1) return result('match',[preferredField(explicit[0])],explicit[0].focus);
    if (named.length) {
      const text=subject(query);
      if (!lexicon.some(topic=>topic.examples.some(ex=>ex.text===text))) return result('unknown');
    }
    const appearance = appearanceFact(query,prior);
    if (appearance) return result('match',[get('guide-appearance')],appearance);
    const followUp=prior && continuationFocus(query,prior);
    if (followUp) return result('match',[prior],followUp);
    const candidates = scored(query,view).filter(c=>c.confident);
    if (!candidates.length) return result('unknown');
    const first=candidates[0];
    if (scopes[first.entry.id] && candidates.some(c=>c!==first && scopes[c.entry.id])) {
      return result('ambiguous',candidates.filter(c=>scopes[c.entry.id]).map(c=>c.entry));
    }
    const close=candidates.filter(c=>first.score-c.score<0.24);
    if (close.length>1) return result('ambiguous',close.slice(0,4).map(c=>c.entry));
    return result('match',[first.entry],focusFor(query,first.entry));
  }

  globalThis.CompanionKnowledge = Object.freeze({revision:115, entries, settings, get, search, rank});
})();
