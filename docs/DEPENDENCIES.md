# 依赖与声音配置

首次体验控制台只需 Node.js、安装包和自己的独立配置。启用某项功能时，再准备该项的依赖。

| 用途 | 需要什么 | 获取位置与配置入口 |
| --- | --- | --- |
| 控制台及本地向导 | Windows、Node.js 24.24.0（含 npm）、现代浏览器。向导能在本机查知识卡，动态形象使用 WebGL。 | [Node.js 24.24.0](https://github.com/nodejs/node/releases/tag/v24.24.0) · [初始化及启动步骤](USER_GUIDE.md) |
| 运行角色对话 | DSH 0.3.0-rc.2、对应 SDK、Web 与代理组件，以及在 DSH 授权的模型。 | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [DSH 固定版本](https://www.npmjs.com/package/@deepseek-ai/dsh/v/0.3.0-rc.2) |
| QQ 私聊与群聊 | 正向 OneBot 11 WebSocket 服务；Galatea 的内置客户端依赖 `ws`。普通 QQ 的登录在所选协议端完成。 | [OneBot 11](https://11.onebot.dev/) · [NapCatQQ](https://github.com/NapNeko/NapCatQQ) · [ws](https://github.com/websockets/ws) |
| 用订阅里的氢回私聊、查看五小时和周额度 | 已登录自己订阅账户的官方 Antigravity CLI（本版实测 1.5.25）。额度查询需要 CLI 支持 `usage --json`；关闭浏览器后继续监测需要保持 Galatea 控制台服务运行。只用 DSH 可跳过本项。 | [Google 安装与登录](https://antigravity.google/docs/cli/tutorial/) · [配置连接与额度](EXTERNAL_AGENTS.md) |
| 浏览器陪读 | Windows PowerShell 5.1、Chrome 或 Edge、运行中的独立 DSH、已启用的 OneBot 与选页共享。扩展和本机桥均在 ZIP 中，使用者按需安装。 | [陪读扩展和本机桥配置](BROWSER_SHARE.md) |
| 聊天语音 | 可选 GPT-SoVITS、CosyVoice 3 或 IndexTTS 2.5，另备本机环境、匹配权重和有权使用的参考录音。 | [IndexTTS 2.5 安装](#indextts-25) · [GPT-SoVITS](https://github.com/bilibili/GPT-SoVITS) · [CosyVoice](https://github.com/QwenAudio/CosyVoice) · [CosyVoice 3 权重](https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512) |
| 视频、图片及语音转写 | 依任务配置 FFmpeg/FFprobe、Python、Pillow；本地识别还有 FunASR、PyTorch 和对应 VAD/ASR 权重。 | [FFmpeg 的 Windows 下载入口](https://ffmpeg.org/download.html) · [Python](https://www.python.org/downloads/windows/) · [Pillow](https://github.com/python-pillow/Pillow) · [FunASR](https://github.com/modelscope/FunASR) · [PyTorch](https://pytorch.org/get-started/locally/) · [SenseVoiceSmall 模型卡](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) |
| 识别媒体来源 | 开启后，用户明确要求查番时会将选中的一张图交给 trace.moe；识曲时 AudD 收到不超过 12 秒的原声，人声也可能在片段内。识曲需管理员提供 `GALATEA_AUDD_API_TOKEN`，费用按所用账户方案。关闭并保存对应开关即可停用。 | [trace.moe 接口](https://soruly.github.io/trace.moe-api/) · [AudD 接口](https://docs.audd.io/) · [AudD 账户和额度](https://dashboard.audd.io/) |
| 按导唱生成歌声 | 管理员可使用随包脚本，需另外安装 Seed-VC V1 的歌声转换环境与权重，以及自己的导唱和音色参考。 | [Seed-VC 安装与模型](https://github.com/Plachtaa/seed-vc) · [歌声配置模板](../config/song-engine.example.json) |

## 本机服务与控制台

Galatea 识别初始化过的独立 DSH profile。控制台的「一键唤醒」可启动该安装的 DSH。要同时启动外部服务，可将[本机服务模板](../config/release/console-host.example.json)复制到管理目录，命名为 `console-host.json`。为实际使用的服务填写自身的可执行文件绝对路径、单独的 `args` 参数数组及本机健康检查地址（适用时）。其余项目可省略。正在外部运行的服务可以继续使用。修改后重新启动控制台。

- `dshPort` 默认 3221，`consolePort` 默认 3210。QQ 点唱使用 `consolePort` 中所选的控制台端口。自行运行 DSH 时也用相同的 DSH 地址和 profile。
- `services.qq` 可填自己的 OneBot 客户端。配对、登录和 QQ 连接授权仍通过协议端与控制台进行。
- `services.tts`、`services.asr` 可填本机进程。使用 CosyVoice 3 或 IndexTTS 2.5 时，直接通过声音实验室设置其路径和参考音。
- `art.background`、`art.profile` 可按需填自己的本机 JPG 背景和 PNG 头像，用在控制台首页；悬浮向导外观可在控制台另选。

若要启用入站 QQ 语音转写，在部署文件的 `asr` 中按[语音识别模板](../config/asr.example.json)配置，并在声音实验室打开「识别收到的语音」。已安装 FunASR 和 Paraformer、VAD、标点模型的用户可以用随包脚本启动本机端点。脚本从给出的引擎目录读取 `tools/asr/models` 和 `runtime/ffmpeg.exe`。Windows 设置示例把实际的引擎目录作为脚本的第一个参数。[本机 ASR 启动脚本](../scripts/social-asr-service.py)

## 聊天语音

**CosyVoice 3** 使用本机 Python 加载源码与模型。先按上游步骤安装含 Matcha-TTS 子模块的源码、兼容依赖和 `Fun-CosyVoice3-0.5B-2512` 权重。进入「声音实验室 → 语音引擎接入与参考音管理」，选择 Python、源码目录和模型目录并保存。源码目录包含 `cosyvoice` 和 `third_party/Matcha-TTS`，模型目录包含 `cosyvoice3.yaml`。从文件夹选择多条录音时，只登记你勾选的文件；可单独修改每条的显示名。建议先用一条 1–30 秒、至少 16 kHz 的清晰对白。PCM16 WAV 可直接使用，MP3/FLAC 另需本机 FFmpeg。[官方安装与推理说明](https://github.com/QwenAudio/CosyVoice)

**GPT-SoVITS** 使用引擎的本机 `POST /tts` 接口。先按上游说明启动与你的权重匹配的 `api_v2.py` 服务。从初始化输出的路径打开自己的 `deployment.json`，在 `voice` 对象内按模板填本机接口、参考 WAV 的完整路径、准确逐字转写，将 `enabled` 设为 `true`。保留同一文件的其他字段后保存，在下次 DSH 启动时载入。可为不同情绪设置独立的参考音；初次配置可先用默认一条。[配置模板](../config/voice.example.json) · [上游说明](https://github.com/bilibili/GPT-SoVITS)

匹配的 GPT-SoVITS V5 Turbo 用户可选用随包启动器在空闲时预热自己的参考音。用引擎自己的 Python 启动，依次传入引擎目录、推理 YAML、9880 和单独保存的语音配置文件。需要符合 `engineModel: "v5turbo"` 并按已核验的模型参数配置自己的默认 `warm` 语音档。显存不足或正在合成时跳过预热。[TTS 启动脚本](../scripts/run-social-tts.py)

回到「声音实验室 → 合成聊天语音」点击「重新检查」，选择引擎与参考音，输入目标语言的台词并本机试听。可选择中、日、英语，也可把台词语言设为自动。参考音语言可以与要说的语言不同；要合成日语，请提供日文台词。试听满意后点「设为默认聊天语音」，下次本机试听和 QQ 聊天沿用该声音。要让角色在 QQ 发语音，还需开启聊天语音回复并具备可用的 OneBot 语音投递。已有 GPT-SoVITS 或 CosyVoice 3 配置可沿用原来的选择。要在 QQ 使用 IndexTTS 2.5，须亲自保存默认聊天语音；明确选定的参考音丢失时，重新选择再保存。[参考音登记格式](../config/voice-preview.example.json)

## IndexTTS 2.5

这是一个可选的本地聊天语音引擎。准备单独的安装目录（例如 D 盘），使用 Python 3.10 或 3.11、匹配的 CUDA 版 PyTorch 和 NVIDIA 显卡。在上游源码目录按官方步骤安装依赖。请选含 `indextts/infer_v2_5.py` 的源码版本。在该环境运行 `python -c "import torch; print(torch.cuda.is_available())"` 应显示 `True`。[源码与安装说明](https://github.com/index-tts/index-tts) · [2.5 模型卡及使用许可](https://huggingface.co/IndexTeam/IndexTTS-2.5)

上游给出的推理显存参考值约为 6 GB。显卡还在跑游戏或其他模型时，先看任务管理器里剩余的专用显存。即使是 8 GB 显卡，其他程序占用较多时第一句也可能超时。[上游运行要求](https://huggingface.co/IndexTeam/IndexTTS-2.5#getting-started)

装好上游环境和 Hugging Face 命令行后，可以在源码目录运行 `hf download IndexTeam/IndexTTS-2.5 --local-dir checkpoints` 获取主权重，在控制台选这个 `checkpoints` 文件夹。聊天合成全程离线，需要提前备齐以下文件。保存位置时，控制台会指出第一个缺少的文件。

| 放在哪里 | 放什么 |
| --- | --- |
| 权重目录根部 | [IndexTTS-2.5 主权重](https://huggingface.co/IndexTeam/IndexTTS-2.5/tree/main)，包括 `config.yaml`、`gpt.pth`、`s2mel.pth`、`codec.pth`、`feat1.pt`、`feat2.pt`、`wav2vec2bert_stats.pt`、`multilingual_zh_ja_yue_char_del.tiktoken` |
| `hf_cache/w2v-bert-2.0/` | [w2v-BERT](https://huggingface.co/facebook/w2v-bert-2.0/tree/main) 的 `config.json`、`preprocessor_config.json`、`model.safetensors` |
| `hf_cache/` | [CAM++](https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common/files) 的 `campplus_cn_common.bin` |
| `hf_cache/bigvgan/` | [BigVGAN 22 kHz](https://huggingface.co/nvidia/bigvgan_v2_22khz_80band_256x/tree/main) 的 `config.json` 和 `bigvgan_generator.pt` |

准备一条自己有权使用的清晰录音。可直接登记 1–30 秒、至少 16 kHz 的 PCM16 WAV，导入 MP3/FLAC 时还需 FFmpeg。[去声音实验室试听并设为 QQ 声音](USER_GUIDE.md#用-indextts-25-发聊天语音)

## 音乐工作台、音乐账号与歌声

1. 在管理目录的 `voice` 子目录中，按[音频工具模板](../config/music-tools.example.json)保存 `engine.json`。写入已有的本机 Python 与音频工具目录。工具目录含 `runtime/ffmpeg.exe` 与 `runtime/ffprobe.exe`。本地曲库查找只需目录和音频；播放原录音、在线缓存校验需要这些工具。
2. 在「声音实验室 → 音乐工作台 → 曲库目录与点歌设置」填写已有曲库目录，按需打开联网查歌与 QQ 点唱。播放器只在控制台播放。QQ 点唱会生成角色翻唱，且需同时配置语音投递能力。平台录音的实际下载权限按所选歌曲、账号和平台状态核验。
3. 配置角色翻唱时，在音频工具目录准备与当前程序兼容的 GPT-SoVITS 分轨环境，含 `tools/uvr5/bsroformer.py` 与相应本地模型。再将[歌声配置模板](../config/song-engine.example.json)保存为管理目录下的 `external-engines/seed-vc/singing-private.json`。填写 Seed-VC 根目录、独立 Python 和自己的参考音。从「歌声引擎」点击「检查并准备歌声引擎」查看缺少的组件。[Seed-VC](https://github.com/Plachtaa/seed-vc) · [GPT-SoVITS](https://github.com/bilibili/GPT-SoVITS)

「音乐账号」中，QQ 音乐通过独立的 Edge 或 Chrome 窗口核对网页登录状态。网易云扫码需先在管理目录的 `external-engines/music-accounts/netease-node` 中安装二维码生成器。在 PowerShell 中使用同一个安装的 `$adminRoot` 执行下列命令，再到控制台点「扫码连接」并在手机网易云音乐确认。[node-qrcode](https://github.com/soldair/node-qrcode)

```powershell
$qrTools = Join-Path $adminRoot 'external-engines/music-accounts/netease-node'
New-Item -ItemType Directory -Force -Path $qrTools | Out-Null
npm.cmd install --prefix $qrTools --no-audit --no-fund --save-exact qrcode@1.5.4
```

歌声从导唱获取旋律、咬字与节奏，另用参考人声做音色转换，与聊天 TTS 分开配置。准备上游 V1 的 `inference.py`、44.1 kHz F0 歌声权重和相关缓存，按模板填写引擎根目录、Python 及参考人声。保管私人配置时使用自己的目录。以下命令在解压目录执行，输出目录的父目录须已存在，输出目录本身须是新目录。[Seed-VC 推理入口](https://github.com/Plachtaa/seed-vc/blob/51383efd921027683c89e5348211d93ff12ac2a8/inference.py)

```powershell
$songConfig = Read-Host '输入自己的歌声配置 JSON 路径'
$guideWav = Read-Host '输入 1 至 30 秒的导唱 WAV 路径'
$outputDir = Read-Host '输入一个新的输出目录'
node .\scripts\render-song-preview.mjs $songConfig $guideWav $outputDir
```

随包的动态形象在控制台用网格绘制，网页陪读用同一形象的轻量动画。第三方引擎、运行环境、权重、外部服务账号、参考音和导唱由安装者自行准备。[随包形象说明](COMPANION_APPEARANCE.md)
