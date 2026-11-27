# Galatea · 伽拉忒亚

**一个运行在 DeepSeek Harness 上的 QQ 角色插件，附本机管理控制台。** 你可以给角色设定性格、允许她参与哪些会话、一起积累哪些经历，也可以让她管理提醒，或用你选的声音聊天。

![演示控制台中，悬浮向导回答如何创建提醒](screenshots/console.png)

## Windows 预览版

本版为 **1.70.15**。在发布页选择对应版本，从 **Assets** 下载 `Galatea-Windows-preview.zip` 和 `SHA256SUMS.txt`。安装包里有校验清单、初始化器、控制台、示例配置、动态向导，以及 Chrome / Edge 网页陪读扩展和 Windows 本机桥。[GitHub Releases](https://github.com/young-Lw/dsh-galatea/releases)

1. 安装 Windows 版 Node.js。此预览针对 Node.js 22 和 DSH 0.2.1-rc.2。[Node.js 22.20.0 官方发行页](https://github.com/nodejs/node/releases/tag/v22.20.0)
2. 按手册核对 ZIP 校验值并解压。在独立目录初始化角色、安装宿主依赖，再启动 DSH 和本机控制台。[安装、启动、升级与回退](docs/USER_GUIDE.md)
3. 想接入 QQ 时，先准备好自己的 OneBot 11 正向 WebSocket 服务，再在「服务与诊断」核对账号并启用。只体验控制台和操作向导，可以把这步留到以后。[各功能的依赖与官方地址](docs/DEPENDENCIES.md)
4. 想陪读网页时，按手册注册随包本机桥、加载浏览器扩展，并在控制台开启选页共享。[陪读扩展安装与使用](docs/BROWSER_SHARE.md)

## 可以从这些地方开始

| 想做什么 | 打开哪里 |
| --- | --- |
| 设置角色怎么称呼你、聊天时是否用自己的经历 | 「角色与称呼」。在「话题与记忆」查看共同话题、群内用法和已有依据。 |
| 调整谁能和角色聊天、她主动找谁 | 「服务与诊断」管理连接，「主动与群聊」调整交流机会。在向导输入“让她更常主动找我”可以定位原控件。 |
| 设置提醒或持续关注 | 「手账」。在周历选时间，安排一次、每日、工作日或每周重复，也可关注指定的公开订阅源。 |
| 使用自己的聊天声音 | 「声音实验室」。分别接入 GPT-SoVITS 或 CosyVoice 3，先试听，再保存 QQ 聊天默认声音。 |
| 问控制台如何操作 | 点击角落的悬浮向导，例如问“调节语音在哪？”；跟着答案跳到控件，仍由你修改和保存。也可直接读[本地向导手册](docs/CONSOLE_GUIDE_KNOWLEDGE.md)。 |
| 设置悬浮向导外观 | 随包的蓝发鲸鱼娘会眨眼、招手，并随互动切换姿势。也可在「全局设置 → 控制台外观 → 向导外观」换成书签伙伴或静态书签。形象在浏览器内绘制，无需安装 Cubism。[角色外观与素材说明](docs/COMPANION_APPEARANCE.md) |
| 与角色一起看网页 | 在「全局设置 → 联网查证」开启选页共享，在 Chrome 或 Edge 的扩展里预览并开始。可以直接在扩展面板、网页伙伴或自己的 QQ 私聊提问。[陪读手册](docs/BROWSER_SHARE.md) |

首次启动关闭 QQ 和可选的联网、音频功能。独立安装将控制台与 DSH、QQ 协议端及声音工具接在一起。配置好相应的外部依赖后，可从控制台唤醒本机服务、使用音乐账号、配置在线曲库和试听歌声。[依赖与功能范围](docs/DEPENDENCIES.md)

## 设计、实现与参考

维护者 **young-Lw** 提出产品需求、确定使用场景与权限边界，并参与实际体验验收。**OpenAI Codex** 承担主要技术设计、代码实现与测试。DSH 提供模型和宿主服务，Galatea 自己管理角色、关系、记忆和日程，内置 OneBot 客户端连接使用者选择的 QQ 协议端。

- 内置 OneBot 客户端改编了 **dsh-napcat** 的会话标识、消息分段、表情与 DSH 接入。首次安装无需再安装这个适配插件。[dsh-napcat](https://github.com/wzwei1990/dsh-napcat) · [OneBot 11 协议](https://11.onebot.dev/)
- B 站读取采用了 **dsh-bilibili** 的签名与请求格式；视频缩略图拼版参考 **dsh-bili-watch** 的思路。[dsh-bilibili](https://github.com/CZX2244/dsh-bilibili) · [dsh-bili-watch](https://github.com/Sacredbluedragon/dsh-bili-watch)
- 社交系统的设计调研参考 **WaveMemory** 如何组织关系经历、**MaiBot** 如何学习不同群的表达，以及 **MoFox** 如何选择参与话题的时机。这些能力在 Galatea 的本地记忆和日程里实现。[WaveMemory](https://github.com/vivy1024/astrbot_plugin_wave_memory) · [MaiBot](https://github.com/Mai-with-u/MaiBot) · [MoFox](https://github.com/MoFox-Studio/MoFox_Bot)
- 音乐平台接口、官网登录思路和可选声音引擎各有所据。随包声明列出改编位置、原作者、许可及参考项目。[第三方声明](docs/THIRD_PARTY_NOTICES.md) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

Galatea 自有代码采用 MIT 许可。随包蓝发鲸鱼娘源于社区角色，女仆造型由 ZipZipPipe 基于上善无形的原角色二次设计。项目新增的分层、网格、动作和表情供控制台向导使用。美术的分发条款见外观说明。[代码许可证](LICENSE) · [ZipZipPipe 的作品说明](https://www.bilibili.com/video/BV14R4X68EFZ/) · [外观素材说明](docs/COMPANION_APPEARANCE.md)
