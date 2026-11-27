# 安装与使用网页陪读

Windows 预览 ZIP 同时提供 Chrome / Edge 扩展和 Windows 本机桥。浏览器送来的选页材料通过本机桥交给你正在使用的 Galatea。你需要已启动的独立 DSH、已配置的模型和与该安装对应的 OneBot 连接。在扩展面板提问时，答复优先显示在面板。也可以在自己的 QQ 私聊继续聊。

## 1. 注册本机桥

用平时启动浏览器和 DSH 的 Windows 账户，在 ZIP 的解压根目录打开 PowerShell。使用[初始化手册](USER_GUIDE.md)里的 `$adminRoot`。若另开了窗口，先恢复这个变量。默认位置如下。自定义过管理目录的用户应改为实际位置。

```powershell
$adminRoot = Join-Path (Join-Path $env:LOCALAPPDATA 'GalateaPreview') 'admin'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\integrations\browser-share\host\install.ps1 -AdminRoot $adminRoot
if ($LASTEXITCODE -ne 0) { throw '本机桥注册失败，请查看上方的错误信息' }
```

安装器使用 Windows PowerShell 5.1，按当前用户注册 Chrome 和 Edge 的本机消息入口，并在当前用户目录生成配对。注册只接受随包扩展的固定 ID。若包中附有网页伙伴形象，安装时会登记其轻量动画。`-ExecutionPolicy Bypass` 仅作用于上述子进程。注册后到控制台「全局设置 → 联网查证」打开「允许本人选页共享」，按需打开「允许共享截图」，然后保存，等页面显示本机桥可用。[随包本机桥安装脚本](../integrations/browser-share/host/install.ps1) · [Chrome 本机消息机制](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)

## 2. 加载扩展

1. 在 Chrome 地址栏打开 `chrome://extensions`，或在 Edge 打开 `edge://extensions`。
2. 打开开发人员模式，选择「加载已解压的扩展程序」或「加载解压缩的扩展」。
3. 选择解压目录下的 `integrations/browser-share/extension`，即含 `manifest.json` 的目录。在工具栏扩展菜单打开「网页陪读」，也可把它固定到工具栏。[扩展清单](../integrations/browser-share/extension/manifest.json) · [Chrome 官方安装步骤](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) · [Edge 官方安装步骤](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading)

## 3. 开始或停止

1. 到要读的普通 HTTPS 网页，在要分享的标签页点开扩展，再点「准备陪读当前页」，检查预览显示的来源。若想让角色读网页画面，还需要勾选「一起看画面（同步当前页截图）」。需要网页上的悬浮入口时可勾选「在网页显示陪读伙伴」。
2. 点「开始连续陪读」。在工具栏里的「聊聊这一页」提问，也可以点网页上的伙伴，或到本人 QQ 私聊直接聊当前页。选了本次主动开口时，可选在扩展面板还是本人 QQ 私聊里出现。普通问答无需共享编号，编号入口仍可单次分享。
3. 共享最长 15 分钟。留在同一标签页、在同站点同源内换页可以接续。换站要在新页重新开启。结束时点「结束此页陪读」。想同时撤销之前的编号，点「停止所有共享」。

扩展只读取你选定标签页当前视口的文字和可选截图。它用临时标签页权限，在限定时间内随浏览变化更新。截图供回答时按需使用，可能交给你已授权的 DSH 模型处理。登录输入框、嵌入页面等情况可能限制采样。截图不包含声音。网页材料按陪读有效期管理，群聊成员无法借此读取你的共享页。

网页伙伴使用角色的轻量动画，可眨眼、招手，并在互动或空闲时改变表情和动作。控制台使用同一形象的网格绘制版。两个入口都支持系统的减少动态效果设置。已有自配的网页伙伴外观沿用原来的安装。[外观与素材说明](COMPANION_APPEARANCE.md)

## 4. 更新、停用及排查

- 从新 ZIP 更新时，先结束正在进行的陪读，按第 1 节为同一个 `$adminRoot` 重跑注册脚本。在浏览器扩展管理页移除旧目录的扩展，再加载新版 ZIP 里的扩展目录。移动或移除扩展目录后，浏览器需要按新位置重新加载。
- 扩展提示无法连接时，确认当前运行的是配对的 DSH 安装、OneBot 连接已启用、控制台的选页共享已保存。若脚本提示存在其他注册，请先核对旧绑定对应哪一个管理目录。确定要切换后再用旧管理目录卸载。
- 只想暂时停用，可结束共享，再关闭控制台的「允许本人选页共享」并保存。想卸载时，从扩展管理页移除「网页陪读」，再从解压根目录以原来的 `$adminRoot` 执行以下命令。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\integrations\browser-share\host\install.ps1 -AdminRoot $adminRoot -Uninstall
```
