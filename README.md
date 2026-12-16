![Galatea · 今天，也想和你聊聊。](screenshots/galatea-cover.png)

**[下载当前预览版](https://github.com/young-Lw/dsh-galatea/releases/download/v1.70.100-preview.1/Galatea-Windows-preview.zip)** · [历史版本](https://github.com/young-Lw/dsh-galatea/releases) · [先逛控制台](#先逛控制台) · [接入 QQ](#接入我的-qq) · [微信私聊](docs/USER_GUIDE.md#微信文字私聊)

# Galatea · 伽拉忒亚

给 QQ 加个有自己生活的 AI 聊天伙伴。她会记住你们聊过的事，也会攒下自己的小爱好。熟了以后，有时是她先发来一句。

> **你**　今天那四小节终于弹顺了！！  
> **她**　等下，昨天你说要把它从谱子上撕掉的那段吗  
> **你**　对啊，给你听听？  
> **她**　要！我那张雨天歌单还缺个开头呢

上面是一段聊天示例。封面的小鲸鱼是控制台向导，**你的聊天伙伴由你设定**。把她写成一只爱听摇滚的蓝鲸，或者一家深夜唱片店的老板，都行。

## 从哪里开始？

- **[先逛控制台](#先逛控制台)**　准备 Windows、Node.js 24.24.0 和浏览器。初始化要填两个不同的 QQ 号。只逛界面不用登录 QQ，也不用配模型。
- **[用 QQ 聊天](#接入我的-qq)**　再装 DeepSeek Harness（DSH），接好聊天模型。用 NapCatQQ 等工具登录角色的 QQ 号，你照常用自己的号聊天。
- **[用微信私聊](docs/USER_GUIDE.md#微信文字私聊)**　完成控制台初始化，准备好 DSH 和聊天模型。在「服务与诊断」用手机微信扫码。无需电脑微信，角色 QQ 可以离线。单独发「查心情和兴趣」就能看她现在的心情和最近的爱好。

**想听她说话或唱歌？** 文字聊天可以先跳过这些。聊天语音选 GPT-SoVITS、CosyVoice 3 或 IndexTTS 2.5 其中一个。翻唱另用 Seed-VC V1。

<details>
<summary>查看语音、翻唱和其他模型的准备清单</summary>

- **聊天语音**　准备所选引擎的运行环境、模型权重和有权使用的参考录音。IndexTTS 2.5 需要 NVIDIA 显卡。去「声音实验室」试听，喜欢再点「设为默认聊天语音」。识别你发来的语音也要另配。[语音依赖与下载](docs/DEPENDENCIES.md#聊天语音)
- **角色翻唱**　准备 Python、Seed-VC V1 歌声权重、导唱和音色参考。直接拿成品歌曲点唱还需 FFmpeg、FFprobe 和 GPT-SoVITS 的人声分离环境与模型。[音乐工作台](docs/DEPENDENCIES.md#音乐工作台音乐账号与歌声)
- **给彼此起个昵称。**　在「角色与称呼」填上你们的叫法，看一句问候预览，喜欢再保存。QQ 身份和角色卡都不变。
- **夜里想安静一点？**　在「全局设置」选好静默时段，核对时间轴后保存。你仍能找她聊天。到点的手账通知会跳过这一次，包含「一定提醒」。
- **QQ 断了，或语音没启动？**　点「今日总览」里的提示，直接去处理。回到首页就能看恢复情况。
- **谁在回 QQ？**　打开「Agent 与额度」就能看到当前回复者、各连接的余量和切换条件。点额度行查看详情。
- **换模型**　「Agent 与额度」里能分别选 DSH 的聊天和后台模型。想用 Antigravity 回 QQ，还要保留 DSH、装好并登录官方 CLI。可查五小时和周额度，选择用完后是否换回 DSH。[连接与自动切换](docs/EXTERNAL_AGENTS.md)

</details>

[她的一天](#她有自己的一天)　·　[跨平台记忆](#换个聊天窗口还能接着聊吗)　·　[手账实图](#这一周想做的事)

## 她有自己的一天

**「你那张歌单，排到第几首了？」**

昨天她挑好了开场曲，今天又想把鼓点最重的那首挪到后面。打开 **生活与心情**，从晨光到星夜，海边的插画会跟着她的时钟换。看看她正忙什么、哪件小事影响了心情、接下来有什么安排。往下翻还能找到上次没做完的项目。电脑关着时错过的活动不会算作已完成。

![演示控制台里，角色为歌单留下上次的感受和下一次想试的事](screenshots/inner-life.png)

想试试让她把日常聊进 QQ，可以从这两步开始。

1. 在 **生活与心情** 打开「模型补全生活细节」和「让日常接着上次的小事继续」，保存。她有空时就能接着折腾上回的小项目，会用到后台模型额度。
2. 在 **角色与称呼** 打开「聊天时结合自己的经历与看法」，保存。等她积累了一点经历，挑件你也感兴趣的事问问她。

### 换个聊天窗口，还能接着聊吗？

| 什么时候 | 你说的话 |
| --- | --- |
| 昨晚 · QQ | 明天下午四点去海边喝茶，还是靠窗那桌。 |
| 后来 · 微信 | 改到五点，店不变。 |
| 今天 · QQ | 那我几点去？ |

在 **服务与诊断 → 微信私聊** 关联自己的两个账号后，她能找回微信里那句「改到五点」。要是还约了七点看首映，她可以先问「喝茶还是看电影？」

两端共用好感度，聊天记录分开存。用部署角色卡时，只开微信也能继续生活、积累兴趣。两个平台同时在线只推进一次，共用后台额度。群聊看不到这两份私聊记录。[扫码与关联](docs/USER_GUIDE.md#微信文字私聊)

### 想和她更熟一点

- **「今天就想吐槽，先别给我出主意。」** 去「关系与画像」看看她记住了哪些相处偏好。她认错了，你也可以直接告诉她。
- **「你怎么突然对这个感兴趣了？」** 去「兴趣与好奇」翻翻她的问题和读到的原文。打开「空闲时阅读公开论坛」并保存，她有空时就能自己找线索。
- **「这个梗可别带去隔壁群。」** 群里的用语按群区分。可以先让她听懂，再决定要不要跟着说。[一起学接梗](docs/CHAT_STYLE_LEARNING.md)

<details>
<summary>想偶尔收到她主动发来的消息？</summary>

初装默认关闭。先在「全局设置」打开「允许主动交流」并保存，再去「主动与群聊 → 互动规则」开启并保存「按时段主动分享」。回到「单个会话」，选中自己的私聊，允许主动开口，点「保存这个对象」。她有没有新鲜事、当时的心情和精力，都会影响她会不会来找你。想睡个好觉，可以在全局设置里定好静默时段。

</details>

## 这一周想做的事

在 QQ 说一句 **「每周五晚上七点提醒我带谱子，一定要提醒我」**。打开手账，点周五就能找到它。这周排练临时改期？点进那条安排，选「只改这一次」。

![手账周议程实图，七天的安排数、一定提醒、偶尔聊起和只记在手账](screenshots/agenda.png)

- **怕忘的事** 选「一定提醒」。想让她随口问问就改成「偶尔聊起」。只想自己看，选「只记在手账」。到点投递需要电脑、DSH 和 QQ 保持在线。
- **等消息的事** 交给「追踪与监测」。比如「帮我看着这场比赛，正赛改期才告诉我」。她会先记下现状，发现改期再带上前后原文和链接来找你。也能关注软件发版和 B 站投稿。[手账与持续关注](docs/USER_GUIDE.md#5-使用控制台)

**一起看网页**　装好扩展和本机桥，开启选页共享就能[一起读当前网页](docs/BROWSER_SHARE.md)，回 QQ 问「最后一场几点开始？」

**找文件和改稿**　在原群 @ 她说「找群文件 比赛规则」，还能[找文件、批改 TXT 或 Markdown 并另存改稿](docs/USER_GUIDE.md#在-qq-找群文件和批改附件)。

## 先逛控制台

**[Windows ZIP](https://github.com/young-Lw/dsh-galatea/releases/download/v1.70.100-preview.1/Galatea-Windows-preview.zip)** · [校验文件](https://github.com/young-Lw/dsh-galatea/releases/download/v1.70.100-preview.1/SHA256SUMS.txt) · [1.70.100 发行说明](https://github.com/young-Lw/dsh-galatea/releases/tag/v1.70.100-preview.1) · [老用户升级](docs/USER_GUIDE.md#6-升级或回退)

**DSH 0.3 升级前的版本**　Galatea 1.70.87 配套 DSH 0.2.1-rc.2。[Windows ZIP](https://github.com/young-Lw/dsh-galatea/releases/download/v1.70.87-preview.1/Galatea-Windows-preview.zip) · [校验文件](https://github.com/young-Lw/dsh-galatea/releases/download/v1.70.87-preview.1/SHA256SUMS.txt) · [发行说明](https://github.com/young-Lw/dsh-galatea/releases/tag/v1.70.87-preview.1) · [浏览所有版本](https://github.com/young-Lw/dsh-galatea/releases)

新旧压缩包文件名相同，请分文件夹保存。已有部署请先看[升级与回退说明](docs/USER_GUIDE.md#6-升级或回退)，保留数据备份。

1. 安装 Node.js。本版实测 24.24.0，常见的 Intel / AMD 电脑选 x64。[Windows x64 安装包](https://nodejs.org/dist/v24.24.0/node-v24.24.0-x64.msi) · [其他机型](https://nodejs.org/dist/v24.24.0/)
2. 把 Galatea 的 ZIP 和校验文件放在同一个文件夹。跟着手册第 1、2 节复制命令，完成校验、解压和初始化。填入的两个 QQ 号在这一步只登记到本机。[从校验安装包开始](docs/USER_GUIDE.md#1-校验安装包)
3. 留在刚才的 PowerShell 窗口，复制下面两行。保持窗口开着，在浏览器打开本机控制台。[打开本机控制台](http://127.0.0.1:3210/)

```powershell
$env:SOCIAL_CONSOLE_DEPLOYMENT = ($result | ConvertFrom-Json).deployment
node .\console\server.mjs
```

打开「今日总览」，试着问小鲸鱼 **「能让她有点自己的看法吗？」** 她会带你找到那个开关。[向导还能回答什么](docs/CONSOLE_GUIDE_KNOWLEDGE.md)

![今日总览显示 DSH 负责日常聊天，本次唤醒将启动 QQ 宿主与本机 QQ 客户端](screenshots/console.png)

## 接入我的 QQ

1. **先把角色跑起来。** 完成[控制台路线](#先逛控制台)的前两步。如果正在逛控制台，在原窗口按 Ctrl+C 停下它。按手册第 3 节安装并启动 DSH（配套版本 0.3.0-rc.2），授权自己的模型服务，再用第二个窗口打开控制台。[启动角色和控制台](docs/USER_GUIDE.md#3-启动-dsh-与控制台)
2. **让两个 QQ 号见面。** 在 NapCatQQ 等连接工具登录角色号，打开 OneBot 11 正向 WebSocket，记下地址与访问令牌。在控制台 **「服务与诊断」** 填入同一地址和令牌，启用并点 **「保存连接」**。[NapCatQQ](https://github.com/NapNeko/NapCatQQ) · [QQ 接入步骤](docs/USER_GUIDE.md#4-让角色接入-qq)
3. **打声招呼。** 看到 **「已连接并确认 QQ 身份」**，核对下面的号码是角色号，就用自己的 QQ 发一句「以后叫我小满吧」。初装只放行你自己的私聊。想换一种相处方式，可以编辑安装时数据目录里的 `persona/ROLE_CARD.md`，写进你喜欢的人设。[角色卡的位置](docs/USER_GUIDE.md#2-初始化自己的角色)

## 制作与鸣谢

**young-Lw** 提出需求、确定场景与权限边界，并参与体验验收。**OpenAI Codex** 承担主要技术设计、代码实现与测试。Galatea 自有代码采用 MIT 许可。[代码许可证](LICENSE)

随包向导取自 DeepSeek 社区的鲸鱼娘二创。原角色设定署名 **上善无形**，女仆造型由 **ZipZipPipe** 二次设计。Galatea 制作了分层、网格、动作与表情，并用随包立绘重新编排了本页封面。角色美术、含角色的封面与截图沿用 **CC BY-NC-SA 4.0**。生活和手账画面使用独立演示数据。[作者作品](https://www.bilibili.com/video/BV14R4X68EFZ/) · [逐项素材说明](docs/COMPANION_APPEARANCE.md)

感谢 **DeepSeek Harness** 提供运行环境。QQ 客户端改编了 **dsh-napcat** 的部分实现，B 站读取采用 **dsh-bilibili** 的签名与请求格式，视频拼图参考 **dsh-bili-watch**。**WaveMemory、MaiBot、MoFox** 分别启发了关系记忆、群聊表达学习与参与话题的设计。[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [第三方作者、来源与许可](docs/THIRD_PARTY_NOTICES.md)
