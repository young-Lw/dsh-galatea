# Galatea 使用手册

本手册适用于 Windows 预览版 **1.70.45**。Galatea 控制台负责设置和查看记录，DeepSeek Harness（DSH）负责运行角色，OneBot 服务负责把消息送到 QQ。三个部分可以分别启动，文字聊天无需语音引擎。

在「角色与称呼」填角色的昵称或她对主人的称呼，点「保存称呼」。首页欢迎当前主人的称呼会随之更新。主人 QQ 另在「QQ 身份」保存。
要让夜里安静，在「全局设置」填入例如 \`22:30-07:30\` 并点「保存静默时段」。所有私聊和群聊的主动发言与手账通知都使用该时段。留在另一页的草稿会在本次打开控制台期间保留。

## 1. 校验安装包

从同一次发布下载 ZIP 和 `SHA256SUMS.txt`，放入任意新目录，在该目录打开 PowerShell。以下命令在校验值一致后才解压。解压目录保留控制台和文档，今后从这里启动控制台。[回到项目首页](../README.md)

```powershell
$archive = 'Galatea-Windows-preview.zip'
$lines = @(Get-Content .\SHA256SUMS.txt | Where-Object { $_ -match '^[a-fA-F0-9]{64}\s+\*?Galatea-Windows-preview\.zip$' })
if ($lines.Count -ne 1) { throw '校验文件中找不到唯一匹配的安装包' }
$expected = ($lines[0] -split '\s+')[0]
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $expected) { throw '安装包校验失败' }
Expand-Archive -LiteralPath $archive -DestinationPath .\Galatea-1.70.45
Set-Location .\Galatea-1.70.45
```

## 2. 初始化自己的角色

先安装含 npm 的 Windows 版 Node.js。在新打开的 PowerShell 运行 `node --version` 和 `npm.cmd --version` 检查安装。后续示例使用本机账户目录中的三个独立子目录，可将 `$base` 换成另一处本机绝对路径。首次安装时，这三处须为空或尚未创建，并且位于解压目录之外。使用自己创建的 profile 名称，如 `galatea-web`。[Node.js 22.20.0 发行页及 Windows 安装程序](https://github.com/nodejs/node/releases/tag/v22.20.0)

在含 `CANDIDATE-MANIFEST.json` 的解压目录运行下列命令。第一项 QQ 号用于识别维护者，第二项是即将连接的角色账号，需为两个不同的 QQ 号。初始化只写本机配置，默认 QQ 连接关闭。

```powershell
$base = Join-Path $env:LOCALAPPDATA 'GalateaPreview'
$dshHome = Join-Path $base 'host'
$dataRoot = Join-Path $base 'data'
$adminRoot = Join-Path $base 'admin'
$profileName = 'galatea-web'
$ownerQQ = Read-Host '请输入维护者自己的 QQ 号'
$botQQ = Read-Host '请输入角色使用的 QQ 号'
$installArgs = @('--dsh-home', $dshHome, '--profile', $profileName, '--data-root', $dataRoot, '--admin-root', $adminRoot, '--owner-qq', $ownerQQ, '--bot-qq', $botQQ)
$result = node .\scripts\init-local-candidate.mjs @installArgs
if ($LASTEXITCODE -ne 0) { throw '初始化未完成，请查看上一行错误' }
$result | ConvertFrom-Json | Format-List
```

记住输出中的 `deployment` 路径，控制台从这里读取本次安装的配置。角色卡是数据目录里的 `persona/ROLE_CARD.md`，首次为中性示例，可改成自己的设定。消息与记忆落在数据目录，管理设置和 OneBot 连接资料在管理目录。请单独备份这三处，升级时还会用到原来的路径和账号。

## 3. 启动 DSH 与控制台

在第 2 节的 PowerShell 窗口继续。如果上次只逛了控制台，今天才接 QQ，请在解压目录重新打开 PowerShell，先复制第 2 节从 `$base` 到 `$profileName` 的五行，用上次的安装位置和名称恢复这些变量。已初始化的角色可以直接接着用。

下面的命令使用随包的锁文件安装独立宿主及运行依赖。第一次需要访问 npm 注册表。锁文件放在独立的 `$dshHome` 根目录，插件位于它下面的 `profiles` 子目录。

```powershell
Copy-Item .\config\release\windows-host\package*.json -Destination $dshHome
npm.cmd ci --prefix $dshHome --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw '宿主依赖安装未完成' }
$env:DSH_HOME = $dshHome
$dsh = Join-Path $dshHome 'node_modules\.bin\dsh.cmd'
& $dsh --profile $profileName --dump-config
if ($LASTEXITCODE -ne 0) { throw 'DSH 配置检查失败' }
& $dsh --profile $profileName --host 127.0.0.1 --port 3221
```

使用 DSH 启动时给出的本机入口，根据宿主提示选择并授权自己的模型服务。保留这个窗口。

**选择聊天和后台模型。** 打开 Galatea 控制台的「Agent 与额度 → DSH 模型」。两栏留空时，DSH 接话和后台任务都沿用它的部署默认模型。选 Antigravity 回复 QQ 时，由 Antigravity 的连接配置决定它用哪个模型。要只换聊天，在第一栏填写已授权的 `提供商ID/模型ID`，第二栏填原来的模型，例如 `deepseek-account/deepseek-flash`。点「保存设置」，核对当前聊天和后台显示的名称。人物、日程和历史仍在原来的部署里；你选的服务商会处理相应聊天或后台资料。

QQ 文字、工具调用、图片输入和后台结构化回答需分别确认模型能力。可先用虚构消息试一次普通问答，再建一项测试提醒并核对手账。DSH 的 OpenAI 兼容提供商可使用 Google 公布的接口和模型 ID。[Google 接入说明](https://aistudio.google.com/docs/openai)

DSH 的登录与模型提供方配置由你使用的宿主版本管理。[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

再到**同一个安装包的解压目录**打开第二个 PowerShell 窗口。若使用了自定义安装位置，将下面的 `$base` 和 profile 名称改成自己的；也可以直接把 `$env:SOCIAL_CONSOLE_DEPLOYMENT` 设为上一步输出的 `deployment` 完整路径。

```powershell
$base = Join-Path $env:LOCALAPPDATA 'GalateaPreview'
$env:SOCIAL_CONSOLE_DEPLOYMENT = Join-Path $base 'host\profiles\galatea-web\node_modules\dsh-social-runtime\deployment.json'
$env:SOCIAL_CONSOLE_PORT = '3210'
node .\console\server.mjs
```

在浏览器访问 [Galatea 本机控制台](http://127.0.0.1:3210/)。打开「角色与称呼」，选定角色称呼并保存。点击右下角向导，问“建一个提醒”，点击回复中的跳转按钮，应进入手账。这两步可以在 QQ 连接关闭时完成。

以后也可由已启动的控制台「一键唤醒」，启动这份安装的 DSH。首次使用前请关闭手动启动的同一 profile，避免同时启动两个进程。要一并启动自己的 QQ 协议端、TTS 或本机识别服务，按依赖手册填入它们的可执行程序与参数。独立 DSH 默认用端口 3221，控制台默认 3210。自定义端口时，在管理目录的 `console-host.json` 设置 `dshPort` 或 `consolePort`，再按同一端口访问；QQ 点唱读取同一份端口配置。[本机服务配置](DEPENDENCIES.md#本机服务与控制台)

## 4. 让角色接入 QQ

1. 单独准备支持 **OneBot 11 正向 WebSocket** 的 QQ 协议端，登录角色的 QQ 号，并在协议端开启 WebSocket 服务、设置访问令牌。采用 NapCatQQ 的用户可从项目页查阅对应平台安装说明。[OneBot 11](https://11.onebot.dev/) · [NapCatQQ](https://github.com/NapNeko/NapCatQQ)
2. 打开「服务与诊断」的 QQ 连接设置，填写协议端实际监听的地址和同一个令牌。设定私聊和群聊的允许范围，勾选启用并保存。首次默认仅允许维护者私聊，群聊关闭。同一角色只启动一套消费 QQ 事件的适配器。
3. 查看控制台显示的连接状态和**已确认的 QQ 身份**。凭据保存在管理目录下的 `onebot-private`，输入框保存后留空即可沿用原令牌。更换服务时先核对维护者和角色账号。
4. 私聊和群聊的常用画像、偏好和关系可按授权与同一 QQ 对应；私聊原文保留在原会话。可在「话题与记忆」检查依据，在「主动与群聊」调整主动交流。语音、群文件和空间动态等额外能力取决于协议端实现。

## 5. 使用控制台

打开「今日总览」，先看 QQ 是否连好，再看谁负责普通文字回复。即使只用氢来写回复，这套 QQ 接入也需要 DSH 宿主和 OneBot 收发消息。首页列出「一键唤醒」这次会带起的服务与 Agent 启动器。核对后再点按钮。

只用 DSH 可以跳过外部连接。想接入其他 Agent，先在「外部连接与唤醒」选择并确认。控制台平时直接检查本机服务是否就绪；需要查看本机进程时可在「服务与诊断」点「刷新状态」。

要换人，点「更换 QQ 回复者」，在「QQ 文字回复」选择平时用谁、达到额度限制时怎么办，点「确认全局回复设置」。这台电脑上已接入的私聊，以及原本就该接话的群聊，都会继承。新开聊天也生效，每段聊天仍保留自己的上下文。要随唤醒打开某个应用或自己的启动脚本，点「调整启动器」，改完点「确认连接设置」。要改 QQ 聊天是否用语音，点「调整语音」，改完点页面底部的「保存设置」。回到首页即可核对已保存的选择。想让控制台持续显示 Antigravity 的五小时和周额度，或按额度暂停、切换 QQ 文字回复，可以继续按外部 Agent 手册设置。[在自己电脑上配置订阅监测与切换](EXTERNAL_AGENTS.md)

想让角色学朋友说话，又担心她在不合适的时候玩梗，可以从「角色与称呼 → 说话的小习惯」开始。[群内用语、公开阅读和口头习惯的设置](CHAT_STYLE_LEARNING.md)

| 场景 | 操作与结果 |
| --- | --- |
| 控制主动发言 | 向向导提问“让她更常主动找我”可调整某个会话；提问“所有会话都不主动”定位全局总控。按目标页面的保存按钮提交。 |
| 看周议程 | 手账打开「周议程」，可按会话和类型筛选。点一项打开原委托，默认只排个人提醒。切换类型可看核查或汇总，日程的投递记录在「我的日程委托」。 |

在周议程点那一天的事项即可回到原委托。填新日期、时间后点「只改这一次」，其他周仍按原规则。收到提醒后也可以点「勾选办完」，点「撤销办完」就回到待办。QQ 里可以说“把本周日的下午茶移到下周一，只改这一次”，或问“我这周有什么安排”。[跨周示例和重启验收](PLANNER_OCCURRENCES.md)

| 建提醒 | 手账点「新建安排」，也可以在周历点时段。设定分钟、内容、接收会话和重复规则。可在同一页改期、暂停、恢复、取消。要投递到 QQ，电脑、DSH 和 QQ 连接须在线。 |
| 改口或少打扰 | 在 QQ 说「下午茶改成偶尔聊起」，或「下午茶还是一定提醒我」。同一安排沿用原来的时间和接收处。控制台可在「我的日程委托」选方式并点「保存提醒方式」。普通日程默认 10% 抽一次，命中后还需要原会话有主动机会。要关掉，拖动「手账日程聊起概率」到 0% 并保存。原有提醒和订阅通知各自照常。只想留在周历可选「只记在手账」。 |
| 还不知道网址 | 在 QQ 说「帮我关注 Maker Faire，官网有更新就告诉我」。伙伴会按名称搜索并打开候选页，把页面标题和网址列给你。核对举办地与主办方，回「选 2」，15 分钟内也可以回「都不是」。选定前手账里没有任务；重复确认仍是原来那一条。仅在同一个会话里由发起人选择。 |
| 盯比赛、活动或项目的消息 | 「帮我关注青山越野赛，赛程有更新告诉我」会关注所选页面新增的含“赛程”的标题或段落。还可以关注全部新增正文，或明确约定等某一整行文字。第一次读取只记现有内容。检查时间可在「手账 → 追踪与监测 → 修改关注」保存。候选只是可读的搜索结果，选定前请认清主办方和域名。 |
| 只等我在意的变化 | 把公告链接发到 QQ，说「正赛改期就告诉我」。也可以同一条发两处公告一起核实。第一次记住现状，换说法不打扰，真的改了才发前后原句和出处。也可以说「标准票降到 80 元以下才告诉我」。90 元降到 75 元会提醒；接着降到 70 元时保持安静。两边说法不一致时，在原会话问「哪两处公告冲突了？」。在手账的「追踪与监测」里也能看证据、改检查时间。 |
| 网站查到一半，我改主意了 | 在原 QQ 会话说「取消报名页的关注」。同时关注两个报名页时，再指定其中一个网址。取消后，正在查的网页和排队的提醒都不会新发，其他关注继续。若消息已交给 QQ，仍可能收到那一条。[取消与重启实测](WATCH_CANCELLATION.md) |
| 公告页还留着旧赛程 | 比如只等第七届正赛改期。同一页保留第六届旧闻、第七届初版和主办方更正，手账会引用当前适用的具体日期。初版写 5 月 16 日，更正写 5 月 23 日，已关注的人收到一次改期通知；更正后才开始关注的人直接记下 23 日。点「核查记录与条目」能看当时的前后原句。[三份同页公告的实测](EVENT_NOTICE_REGRESSION.md) |
| 等官网开放报名 | 先在 QQ 发报名页链接，再说「等这个展会开放报名了告诉我」。或在手账「新建关注 → 等什么变化」选「网页开放报名」。首次成功只记现状；后来从未开放变为开放，报告一次并附原链接。可以改检查时间，也能在原会话问「展会报名页上次为什么没查到？」。它会区分最近失败与上次成功看到的状态。只有图片、登录页、动态加载或相互矛盾的说明时，无法确认。其他活动可指定要等网页出现的整行文字。 |
| 持续关注 | 在 QQ 提供 UP 主空间或 UID，或公开 RSS、Atom 地址，请角色留意更新。打开手账「追踪与监测」，按接收会话找到来源。点「修改关注」可改核查时刻，点「保存关注设置」生效。回原 QQ 会话问“UID ×× 最近更了什么”。有公开订阅源的软件发版或站点公告也可以这样关注。首次成功核查记下旧稿，之后才报告变化。 |
| 管理共同记忆与兴趣 | 「话题与记忆」查看可核对来源的话题；在「角色与称呼」调整能否结合自己的看法。具体功能与页面的开关可由向导定位。 |
| 本机试听与默认聊天声音 | 在「声音实验室」接入可用的引擎。生成本机试听，确认后点「设为默认聊天语音」。安装、录音要求和唱歌的单独入口见[依赖与声音说明](DEPENDENCIES.md)。 |
| 播放音乐与翻唱 | 打开「声音实验室 → 音乐工作台」，先填自己的曲库目录，再选择「播放原录音」或「合成角色翻唱」。本机配置的 FFmpeg、分轨和歌声引擎决定哪些操作可以执行。[音乐工作台与歌声](DEPENDENCIES.md#音乐工作台音乐账号与歌声) |
| 操作悬浮向导 | 点击随包形象打开输入框，或用键盘聚焦后按 Enter。气泡可以回顾本次问答，关闭问答窗口即清空。可在「全局设置 → 控制台外观」选择「本机角色」「书签伙伴」或「静态书签」。系统的减少动态效果设置会生效。[形象说明](COMPANION_APPEARANCE.md) |
| 网页陪读 | 解压目录里提供 Chrome / Edge 扩展和 Windows 本机桥。两者装好后，在控制台打开选页共享。一旦开始陪读，可直接从扩展、网页伙伴或本人的 QQ 私聊提问。[陪读安装与使用](BROWSER_SHARE.md) |

向导输入“开启陪读”可定位选页共享开关。其他设置的详细操作卡可直接在解压目录阅读。[控制台向导完整手册](CONSOLE_GUIDE_KNOWLEDGE.md)

在「Agent 与额度」可以连接官方 CLI、选择桌面启动器，或在「本人 QQ 私聊 · 手动文字接班」让 DSH 和氢接着聊。下一轮回复者、实际答复者和 QQ 消息号都在这里看。[设置步骤与接班计划](EXTERNAL_AGENTS.md)

### 首页提示 QQ 或启动器需要处理

点「处理 QQ 连接」，从已登录角色账号的协议端复制正向 WebSocket 地址，填好后点「保存连接」。同一页会先显示保存结果，再显示 DSH 是否已应用、是否确认了 QQ 身份。点「修复启动器」会直接打开对应 Agent 的路径；选用现有的启动文件后点「确认连接设置」，回首页即可核对启动清单。

手机点侧栏「菜单」能看到完整页面名称。在同一标签页内切页或用浏览器返回，QQ 地址、Agent 启动器和底部待保存的设置会保留草稿。底部「保存设置」只提交当前页的通用选项；QQ 连接和 Agent 连接各用表单旁的确认键。

### 按连接选择模型

Antigravity 打开「Agent 与额度 → 外部连接与唤醒」，点「读取可用模型」，在连接列出的原名里选好，再点「确认连接设置」。DSH 到「Agent 与额度 → DSH 模型」读取目录，分别选择聊天和后台的模型，在底部保存。[连接、模型与额度说明](EXTERNAL_AGENTS.md)

### 查看角色的日常和调整聊天频率

「生活与心情」里的作息、近期生活和长期经历都可以点整行展开。改过生活开关后，点页面底部的「保存设置」。「主动与群聊」打开后先选一个现有私聊或群，点「每天」或「每周」，填写平均机会数，再点「保存这个对象」。按钮旁会显示是否保存成功；同页的好友转达回执可直接看到。

这两页收起问答时，角色停在侧栏，可随时点她提问。先前拖动过角色时会沿用你放的位置。

## 6. 升级或回退

1. 为当前安装保留旧 ZIP 和校验文件。停止正在使用该 profile 的 DSH 与 Galatea 控制台，可在各自启动窗口按 Ctrl+C。备份数据目录、管理目录和当前配置。
2. 在新的空目录解压并校验**新版本**安装包；避免覆盖旧解压目录，这样回退时也能恢复与旧插件配套的控制台。按第 2 节用原路径、原账号和原 profile 重新定义变量与 `$installArgs`，随后只执行下面的升级命令。

```powershell
$result = node .\scripts\init-local-candidate.mjs @installArgs --upgrade
if ($LASTEXITCODE -ne 0) { throw '升级未完成，请保留现有安装并查看错误' }
$upgrade = $result | ConvertFrom-Json
$upgrade | Format-List
```

3. **记下 `backup` 的完整值**。升级保留角色、连接配置、会话和记忆。旧 Galatea 自定义 profile 缺少 DSH Web 基础组件时，安装器会补齐宿主清单。验证配置后，从新版解压目录按第 3 节启动。若将来版本变更宿主依赖，按对应版本发行说明更新。
4. 如需回退，先停止这两个服务。在新版本的解压目录，用相同的参数和**此次升级输出**的备份路径执行下列命令。回退后从旧解压目录启动与之匹配的控制台。回退恢复插件代码，保留升级之后的用户数据、当前部署配置和所需 DSH Web 组件。

```powershell
$backupPath = Read-Host '粘贴本次升级返回的 backup 完整路径'
node .\scripts\init-local-candidate.mjs @installArgs --rollback $backupPath
if ($LASTEXITCODE -ne 0) { throw '回退未完成，请查看以上错误' }
```

如遇目录非空或身份不一致，检查是否误用了初装模式、是否选中原 profile。遇到文件占用先退出相应服务，再按失败信息决定是否重试。遇到安装锁时确认没有第二个安装进程，并保留文件和错误信息排查。首次发行支持独立 Galatea profile，已有其他项目的 DSH profile 请另建目录安装。

已启用网页陪读时，升级后用新版随包脚本为同一个管理目录更新本机桥，并从新版 ZIP 的解压目录重新加载扩展。回退时可按旧版手册恢复匹配的本机桥和扩展。[陪读更新步骤](BROWSER_SHARE.md#4-更新停用及排查)

## 供审阅者复验

以下步骤从安装包的解压根目录运行。第一条命令读取候选清单和文件摘要，在本地临时目录用合成身份执行初装、同版升级和回退。它用于检查安装流程；实际 QQ 登录、模型服务和独立 DSH 启动请分别核对。

```powershell
node .\scripts\check-preview.mjs
```

如需将**同一组审阅文件**重新打包，用 Python 3 运行下列命令，并提供一个尚未存在的输出文件。日常安装不需要这个重建工具。

```powershell
python .\scripts\package-windows-preview.py --source . --output ..\Galatea-rebuilt.zip
```

## 让 CosyVoice 3 更快开口

在「声音实验室 → 语音引擎接入与参考音管理 → 计算设备与额外依赖」选择本机可用的 NVIDIA 显卡（CUDA），点「保存引擎位置」。聊天仍使用你选定的参考音。开启聊天语音后，启动聊天服务会提前加载模型；连续发语音时复用，空闲两分钟自动释放，再有语音请求就重新唤醒。CPU 安装也能复用模型。选用 CosyVoice 时，一键唤醒可启动已配置的语音识别，聊天宿主负责加载 CosyVoice。
