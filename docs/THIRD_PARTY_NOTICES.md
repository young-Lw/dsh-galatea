# 第三方声明

Galatea 的自有代码由维护者以 MIT 许可发布。下列改编保留各自的来源与版权声明。角色美术另有素材说明；代码许可不授予第三方图像、录音、歌曲或模型权重的权利。[Galatea 代码许可](../LICENSE) · [控制台角色素材说明](COMPANION_APPEARANCE.md)

## 蓝发鲸鱼娘形象与本机动画

维护者辨认的早期女仆形象来自 ZipZipPipe 的 AI 创作。ZipZipPipe 在 B 站本人投稿中注明，所用鲸鱼娘形象基于 **上善无形** 的原创角色，采用 **CC BY-NC-SA 4.0**；本人动态亦说明非商业条件。该许可要求署名、标明改动，分享改编时采用相同许可。[作者投稿及说明](https://www.bilibili.com/video/BV14R4X68EFZ/) · [作者动态](https://www.bilibili.com/opus/1247156596114456581) · [许可条款摘要](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)

公开包的网格、动作与表情基于维护者确认可公开使用的 AI 生成 Q 版三视图制作。这张图的原帖和追加署名仍欢迎补充。模型导出物及含角色的截图沿用 CC BY-NC-SA 4.0，Galatea 自有代码使用 MIT。完整的署名、改动与单件范围见外观说明。[控制台角色素材说明](COMPANION_APPEARANCE.md)

## 随包改编与协议参考

| 来源 | 本项目中的用途 | 著作权与许可 |
| --- | --- | --- |
| [wzwei1990/dsh-napcat](https://github.com/wzwei1990/dsh-napcat) 0.3.32 | 内置 QQ 适配里的消息分段、表情映射、稳定会话标识与 DSH 上下文衔接。传输、媒体准入、角色记忆和主动逻辑由 Galatea 维护。 | Copyright (c) 2026 dsh-napcat contributors；MIT。[随模块保留的完整声明](../packages/dsh-social-runtime/ONEBOT_THIRD_PARTY.md) |
| [CZX2244/dsh-bilibili](https://github.com/CZX2244/dsh-bilibili) 0.8.0，提交 `c53af9dee30cf04ee759ac6857d5803196fb2a95` | `video-source.mjs` 的 WBI 请求签名和端点格式据此改编。受控读取、观看任务与证据记录由 Galatea 实现。 | Copyright (c) 2026 CZX2244；MIT。[随模块保留的完整声明](../packages/dsh-social-runtime/VIDEO_THIRD_PARTY.md) |
| [NeteaseCloudMusicApiEnhanced/api-enhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) | 控制台的网易云适配参考搜索、歌曲详情、播放和账号请求的协议格式。相应模块为 `music-netease.mjs` 与 `music-login-netease.mjs`。 | Copyright (c) 2013-2022 Binaryify；MIT。下附许可全文。[上游许可证](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/main/LICENSE) |

### MIT License（网易云协议参考）

Copyright (c) 2013-2022 Binaryify

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## 实现思路与外部接口

- **dsh-bili-watch** 是视频缩略图拼版的设计参考。取样范围、进度保存、资源限制与输出均在本插件里实现。[dsh-bili-watch](https://github.com/Sacredbluedragon/dsh-bili-watch)
- 关系经历、表达学习、话题参与和按需检索的设计调研参考了 WaveMemory、MaiBot、MoFox 及 Park 等人的 Generative Agents。日常表达的调研还参考了 AstrBot QQ Natural Chat 对语气和追问的处理，以及 dsh-bili-scroll 对近期发言重复的处理。这些项目和论文属于设计参考，安装 Galatea 无需部署它们。[WaveMemory](https://github.com/vivy1024/astrbot_plugin_wave_memory) · [MaiBot](https://github.com/Mai-with-u/MaiBot) · [MoFox](https://github.com/MoFox-Studio/MoFox_Bot) · [Generative Agents](https://arxiv.org/abs/2304.03442) · [AstrBot QQ Natural Chat](https://github.com/1rua/astrbot-qq-natural-chat-skill) · [dsh-bili-scroll](https://github.com/c1overzz/dsh-bili-scroll)
- **Simple Music** 为“由 QQ 音乐官网完成登录”提供了设计参考，Galatea 使用自己的本地窗口核验逻辑。**QQMusicApi** 用于早期账号桥和公开请求格式调研。旧 QQ 音乐扫码流程暂停，现有官网入口只核验状态。网易云扫码入口按需安装二维码生成器。外部项目依各自许可获取。[Simple Music 的 QQ 音乐说明](https://github.com/Yyyangshenghao/simple-music/blob/master/docs/qq-music-api.md) · [QQMusicApi](https://github.com/L-1124/QQMusicApi)
- **DeepSeek Harness** 提供宿主；**OneBot 11** 定义插件与协议端之间的事件、动作和通信格式；**ws** 提供 WebSocket 客户端。DSH 和 ws 从 npm 单独安装。使用普通 QQ 时，QQ 客户端和所选协议端由安装者自行取得。[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [OneBot 11](https://11.onebot.dev/) · [ws](https://github.com/websockets/ws) · [NapCatQQ](https://github.com/NapNeko/NapCatQQ)
- **IndexTTS 2.5** 由 Bilibili IndexTTS 团队提供。用户自行安装引擎与权重，并遵守所用模型及参考录音的许可。Galatea 安装包提供本地调用适配器。[上游项目及许可](https://github.com/index-tts/index-tts) · [模型与许可](https://huggingface.co/IndexTeam/IndexTTS-2.5)
- **GPT-SoVITS**、**CosyVoice** 与 **Seed-VC** 是可选的本机引擎。Galatea 提供接入代码和配置示例。引擎、权重、配套声库和参考录音单独获取，分别依其使用条款。[GPT-SoVITS](https://github.com/bilibili/GPT-SoVITS) · [CosyVoice](https://github.com/QwenAudio/CosyVoice) · [CosyVoice 3 模型卡](https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512) · [Seed-VC](https://github.com/Plachtaa/seed-vc)
- **trace.moe** 与 **AudD** 是按功能选择的外部检索服务。视频与音频处理可调用本机的 FFmpeg、Python、Pillow 和 ASR 组件。官网入口、功能开关和提交给服务的内容见[依赖说明](DEPENDENCIES.md)。

项目首页的控制台图使用演示数据。角色设置、图像、参考录音或其他由使用者另外添加的材料，应按其各自来源管理和使用。
