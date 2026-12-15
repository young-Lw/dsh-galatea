# 控制台的动态向导

Windows 角色版默认在页面上显示蓝发动态向导。点角色可提问，收起问答后她仍在。按住角色可以拖动。用键盘时，按 Tab 选中她，再用 Enter 打开或用方向键移动。「全局设置 → 控制台外观 → 向导外观」提供「本机角色」「书签伙伴」和「静态书签」，选择立即生效，保存在当前浏览器。想暂时收起角色，打开问答后点「隐藏悬浮入口」。当前页面切换菜单时会记住隐藏状态，点顶栏「显示使用向导」即可恢复。

人物会眨眼，看向附近的鼠标，打开问答时会招手，显示答案时会点头。输入、拖动和短暂无事可做时各有表情或动作。系统启用减少动态效果，或浏览器无法使用 WebGL 时，会显示角色原画。问答和设置导航仍可用。外观与角色称呼、QQ 身份、人格、聊天记录分别配置。

## 安装包里的美术

维护者提供了网络角色参考图，项目据此制作分层、变形与动作。Q 版参考图的原作者及授权尚待核实。控制台用本项目的 WebGL 绘制器读取从 Cubism 编辑工程导出的网格关键姿势、纹理和表情。安装使用不需要 Cubism Editor。随包时，美术位于 `console/assets/bundled-companion/`。

| 文件 | 用途 |
| --- | --- |
| `neutral.png` | 角色原画和静态回退 |
| `atlas.png`、`geometry.json.gz` | 动画纹理、网格、参数和进食动作曲线 |
| `expression-poses.png`、`wry-glints.png` | 交互表情和泪光 |
| `idle-play.png`、`idle-play-alt.png` | 两段限次播放的待机动作 |
| `overlay-portrait.png`、`overlay-wave.png` | 同一套形象在授权网页使用的压缩眨眼和招手动图 |

陪读桥接安装器将网页所需的两段动图、表情和待机资源装入相应配对目录。网页人物沿用同一角色的原画、表情和动作。控制台用网格实时绘制，网页用小尺寸动图，这让每条 Chrome 或 Edge 本机消息控制在浏览器的体积上限内。

书签版以后也可以单独安装有权使用的向导皮肤。请使用与上述格式相容的皮肤包，放入控制台管理目录的 `companion-art/active/`，刷新页面后在「向导外观」选「本机角色」。管理员安装的形象优先，目录存在时只使用其中的资源，以免混入另一角色的身体、表情或动作。原画可用但动作缺失时可继续使用静态人物。

## 素材署名与许可

维护者选定了角色参考图、动作和表情。OpenAI Codex 制作分层、姿势采样、表情、钢盆等道具与前端绘制。动态向导使用上表九件导出物。角色版另含「主动与群聊」海边插画 seaside.jpg 和「生活与心情」的 morning.jpg、noon.jpg、evening.jpg、night.jpg，「兴趣与好奇」的海边书房 study.jpg、「话题与记忆」的海边相册 album.jpg、「关系与画像」的海边合照 friends.jpg、「表情收藏夹」的海边贴纸册 stickers.jpg、「视频小窗」的海边放映场 cinema.jpg、「声音实验室」的海边录音室 studio.jpg 和「今日总览」的海边日常拼画 harbor.jpg、「Agent 与额度」的灯塔 beacon.jpg 和三人海图 chart.jpg（鲸鱼娘、GPT 龙娘、Gemini 猫娘，参考维护者提供的角色图）、「服务与诊断」的海边机房 engineer.jpg 及「角色与称呼」的海边问候 badges.jpg（Q 版鲸鱼娘和两位普通用户），由 OpenAI ImageGen 参考维护者提供的三视图生成，沿用下述角色署名与 CC BY-NC-SA 4.0 许可。原始参考图不随包分发。控制台依靠项目自身的 WebGL 绘制器运行，发行物无需 Cubism 编辑工程、核心二进制或 SDK。

角色版的首页封面以 `neutral.png` 重新编排了标题、蓝白底色和星轨，含角色的封面与向导截图适用相同美术许可。书签版在相同位置展示书签形象。[首页封面](../screenshots/galatea-cover.png) · [向导截图](../screenshots/console.png)

原角色设定署名上善无形，DeepSeek 女仆造型署名 ZipZipPipe。ZipZipPipe 标注其创作基于上善无形的原角色，并声明形象采用 CC BY-NC-SA 4.0。三视图另据维护者确认是允许公开使用的 AI 生成参考图，仍欢迎补充这一具体图版的首发链接与作者声明。[作者作品《AI娘结算画面》](https://www.bilibili.com/video/BV14R4X68EFZ/) · [作者关于形象使用的说明](https://www.bilibili.com/opus/1247156596114456581)

角色美术部分及包含该形象的截图沿用 CC BY-NC-SA 4.0。转载或分享改编时请保留署名、来源和许可，标明修改，仅限非商业用途，改编部分以相同许可分享。Galatea 自有软件仍适用 MIT。[形象许可全文](https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode) · [软件许可证](../LICENSE)
