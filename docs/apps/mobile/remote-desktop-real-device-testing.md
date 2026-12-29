# Android 真机测试操作手册

本文用于验证手机连接 Desktop、远程对话、实时桌面画面和远程输入。它描述的是当前仓库的实际入口，不是一个脱离实现的产品方案。

## 1. 测试前提

准备以下环境：

- Windows、Android SDK、Bun 和仓库依赖已经可用。
- 手机开启 USB 调试，并允许当前电脑的 RSA 调试授权。
- 手机和电脑都能访问互联网。
- 手机端需要先登录 567 API，再从「设备」页扫码配对电脑。
- 手机需要可用的后置摄像头。二维码识别模型随 APK 提供，不要求 Google Play Services。

## 2. 连接 ADB

手机上依次操作：

1. 设置 → 关于手机 → 连续点击版本号 7 次。
2. 返回设置 → 开发者选项 → 开启 USB 调试。
3. USB 连接电脑，选择允许 USB 调试。

PowerShell 检查设备：

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb devices
```

期望看到：

```text
<serial>    device
```

`unauthorized` 表示手机还没有接受 RSA 弹窗；没有设备通常是 USB 线、USB 模式或厂商驱动问题。可以重启 ADB：

```powershell
& $adb kill-server
& $adb start-server
& $adb devices
```

### Xiaomi/HyperOS 额外设置

如果手机是 Xiaomi/HyperOS（例如 `25060RK16C`），还要在开发者选项中打开：

- **USB 调试**。
- **通过 USB 安装**（有些系统显示为“USB 安装”）。
- 如果后续要安装测试 APK，再打开 **USB 调试（安全设置）**，并按提示重新授权。

系统弹出“允许通过 USB 安装”或 RSA 授权时选择允许。保持手机解锁并使用“文件传输”连接模式；否则主 APK 可能能安装，但测试 APK 会被系统报 `INSTALL_FAILED_USER_RESTRICTED`。

## 3. 构建和安装 APK

从仓库根目录进入移动端：

```powershell
$repo = (git rev-parse --show-toplevel)
Set-Location "$repo\apps\mobile"
.\gradlew.bat :androidApp:assembleDebugTest --no-daemon
```

使用日常真机测试包「567 Agent 测试版」。已有测试版需沿用原调试签名，正式版和测试版的数据各自独立。

```powershell
$apk = "$repo\apps\mobile\androidApp\build\outputs\apk\debugTest\androidApp-debugTest.apk"
$package = "com.api567.agent.test"
$serial = "你的真机序列号"
& $adb -s $serial install -r $apk
& $adb -s $serial shell am start -W -n "$package/org.agent567.android.MainActivity"
```

如果安装报 `INSTALL_FAILED_USER_RESTRICTED` 或手机弹出“禁止通过 USB 安装”，在手机上允许“USB 安装/通过 USB 安装应用”（部分厂商还要求关闭“仅充电”安全限制），保持屏幕解锁后重新执行安装。这个错误表示系统拦截了安装授权，不是 APK 构建失败。

建议先只安装主 APK 做手工冒烟测试。测试 APK 是另一份 instrumentation 包，必须单独安装；它安装失败不代表主 APK 不能运行。若 HyperOS 暂时不允许安装测试 APK，自动化 UI 测试继续在 `emulator-5554` 上执行，真机只做主 APK 的手工验收和日志采集。

仅验证 Compose UI 自动化时，可以额外安装测试 APK。它不会替代主 APK，且同样需要手机允许 USB 安装：

```powershell
.\gradlew.bat :shared:assembleAndroidDeviceTest --no-daemon
$testApk = "$repo\apps\mobile\shared\build\outputs\apk\androidTest\shared-androidTest.apk"
& $adb -s $serial install -r -t $testApk
& $adb -s $serial shell am instrument -w -r `
  -e class 'org.agent567.android.ui.EntryAndProfileScreenTest,org.agent567.android.ui.MainScreenInteractionsTest,org.agent567.android.ui.DesktopConversationScreenTest' `
  org.agent567.android.shared.test/androidx.test.runner.AndroidJUnitRunner
```

测试 APK 安装受限时，先完成上面的 USB 安装授权；如果暂时不能授权，仍可继续使用主 APK 做手工真机验收，不能把未执行的自动化结果当作通过。

遇到 `INSTALL_FAILED_UPDATE_INCOMPATIBLE` 时，用 `adb shell pm list packages com.api567.agent` 核对现有安装，按[构建和安装](../../../apps/mobile/README.md#开发)选择同包名、同签名的 APK。清除应用数据无法解决签名冲突。

### 按设备运行专项回归

在 `apps/mobile` 下执行，确认 `adb` 在 PATH 中。从 `adb devices -l` 选择目标序列号。无线调试重新连接后端口可能改变。以下命令以模拟器为例。

```bash
./gradlew :shared:assembleAndroidDeviceTest
bun scripts/test-device.mjs emulator-5554 entry
bun scripts/test-device.mjs emulator-5554 remote
bun scripts/test-device.mjs emulator-5554 recovery
bun scripts/test-device.mjs emulator-5554 workspace
bun scripts/test-device.mjs emulator-5554 connector
bun scripts/test-device.mjs emulator-5554 full
```

Windows 使用 `.\gradlew.bat` 构建。脚本只安装独立的 `org.agent567.android.shared.test` 测试包。已安装包与本地 APK 的 SHA-256 相同时直接运行。修改代码后应先重新构建测试包。脚本读取 Android 的逐项结果并单列跳过的用例。设备未启动、测试进程异常退出、零通过、缺少专项测试类、结果计数不符或断言失败时，脚本返回非零退出码。

运行 `connector` 和 `full` 需要可用的 Bun 和仓库依赖。脚本在电脑回环地址上启动独立测试中继和桌面连接器，系统为两端分配空闲端口，通过 `adb reverse` 连接指定设备。结束时关闭本次启动的进程并移除对应转发。无线调试中断后若出现清理提示，用 `adb -s <序列号> reverse --list` 核对转发。测试连接器使用固定样例生成回复。

| 组名 | 检查范围 | 还需单独实测 |
| --- | --- | --- |
| `entry` | 登录和注册、首次引导、账号及助理会话 | 全新安装、真实账号、覆盖升级 |
| `remote` | 全屏浮层、画面坐标、鼠标、输入法、快捷键、画质和统计 | 真实电脑接收输入、实际延迟和系统授权 |
| `recovery` | 模拟连接故障、各设备会话归属、发送确认及断线恢复 | 两台电脑交替离线、弱网与锁屏 |
| `workspace` | 编辑预览、Termux 命令与回执、安装进度、APK 发现及安装确认 | 手机实际运行语言环境、构建和覆盖安装 |
| `connector` | Android 网关、WebSocket 中继和桌面连接器之间的流式回复、会话 ID 和完成事件 | 外网配对、模型回复和 WebRTC 画面 |
| `full` | 包含以上各组的完整仪器测试，按测试条件列出跳过项 | 真实模型、在线目录和 Termux MCP 安装需要单独启用 |

先用普通权限完成上述验证。带 root 的测试机也应保留系统授权弹窗和用户的电源策略，以便复现日常使用条件。单独记录机型、系统版本、横竖屏、字号、网络和省电模式，便于复查差异。

## 4. 启动 Desktop

真实 UI 验证使用仓库提供的隔离实例，避免读取或修改日常 Desktop 配置：

```powershell
Set-Location $repo
bun run verify:ui:start:fresh
bun run verify:ui:status
```

`status` 输出中的 `running`、`ready`、`ui.reachable` 和 `ui.targetFound` 都应为 `true`。

等待 Electron 窗口出现后：

1. 打开设置 → 远程连接。
2. 确认页面显示“安全中继已配置”。中继地址由 Desktop 的开发配置决定，不在用户界面暴露。
3. 点击生成二维码。第一次建立中继连接可能需要约 30 秒，按钮恢复为“生成二维码”且页面出现二维码后再继续。
4. 保持 Desktop 进程和二维码页面运行，不要重复生成二维码。

已有配对时，使用「刷新二维码」更新地址并保留授权。需要重新授权时，在测试电脑上明确撤销配对，再生成新的配对码。

测试结束后关闭隔离实例：

```powershell
bun run verify:ui:stop
```

## 5. 手机配对

1. 首次启动完成登录或注册。
2. 打开底栏「设备 → 添加设备 → 扫码连接」，按提示授予相机权限，扫描测试电脑的配对码。
3. 完成首次授权后，在设备详情确认电脑名称、状态、连接时长、延迟和系统信息。点击「查看电脑屏幕」后在对应电脑上确认共享。
4. 返回列表，用相同步骤添加第二台电脑。确认总数、在线数和各自的系统。两台同名时，使用列表中的 ID 尾号区分。

首次配对后手机按电脑分别保存恢复凭据。仅刷新二维码时沿用原授权。测试截图和报告应隐藏二维码和邀请内容。

### ADB 深链接自动化

自动化流程可以绕过相机，将测试环境生成的完整邀请直接交给 Android。先验证 APK 已注册协议：

```powershell
& $adb -s $serial shell cmd package query-activities `
  -a android.intent.action.VIEW `
  -d 'agent567://pair?invalid=1' -p $package
```

结果应指向 `com.api567.agent.test/org.agent567.android.MainActivity`。打开真实邀请时指定测试版包名，将完整 URI 作为一个加引号的参数传入，并避免把它打印到终端、CI 日志或测试报告。

```powershell
$invite = '<由隔离 Desktop 当前二维码安全解码得到的完整 URI>'
$quotedInvite = '"' + $invite + '"'
& $adb -s $serial shell am start -W `
  -a android.intent.action.VIEW `
  -d $quotedInvite `
  -p $package
$invite = $null
```

用无效 URI 测试时，App 应显示“配对码无效”和重新生成提示，且不得发起网络连接。

## 6. 验收顺序

按以下顺序逐项确认，先不要打开远程输入：

1. **设备在线**：手机能看到 Desktop 设备。
2. **远程对话**：发送短消息，能收到 Desktop 返回的流式或完整回复。隔离 Desktop 没有模型配置时，应显示可操作的“桌面执行失败”提示；这能证明请求到达电脑，但不能算模型回复通过。
3. **实时画面**：打开设备详情，能看到 Desktop 屏幕；移动窗口或打开应用，手机画面应发生变化。
4. **恢复连接**。锁屏后返回、切换网络或重启手机应用，分别核对两台电脑的连接状态。让其中一台保持离线，确认它仍在列表内，另一台可以继续对话和查看屏幕。离线电脑恢复网络后，从设备详情单独重连。
5. **页面返回**：在聊天、设备详情和设置页按手机系统返回键，应回到应用内上一层，不能直接退出应用。
6. **远程输入**：Desktop 打开允许远程输入后，测试点击、拖动和键盘输入。
7. **撤销配对**：Desktop 撤销后，手机不应继续操作；重新生成二维码后可以重新配对。
8. **同名会话**。在两台电脑打开标题相同、内容不同的会话。分别从历史、任务跟进进入，检查消息、模型、能力和文件属于选中的电脑。
9. **发送目标**。移交草稿或发送会话备份时选择第二台电脑，在确认前将它断网。确认发送停用，第一台没有收到请求。重连后再次确认目标并手动发送。
10. **移除设备**。在测试手机上移除一台电脑并重启应用，检查另一台的配对、会话和未发送草稿。重新添加同名的新电脑后，确认它无法读取已移除电脑的旧会话。
11. **新建电脑对话**。在「新建对话 → 电脑对话」观察默认选中的电脑。让另一台电脑重新上线，确认选择没有随排序变化。断开原目标，检查「开始对话」已停用。手动选择另一台，确认只有新目标收到请求。
12. **临时连接**。通过「添加设备 → 手动连接」输入测试地址。确认设备列表标明「临时连接」。断开后检查详情页的重新添加提示，移除时检查确认框只描述本次临时连接。
13. **连接失败**。所有电脑都离线时，在连接尝试完成前打开电脑会话列表。连接失败后检查列表结束加载，重新连接电脑后可刷新会话。
14. 在「输入模式」选择「直接点按」。打开两块可独立滚动的区域，光标留在左侧，手指在右侧滑动，检查右侧发生滚动。按住再滑动可拖动，长按后原地松开可右击。关闭「单指滑动滚动页面」后复测直接拖动和双指滚动。退出全屏再进入，确认开关保留。
15. 拖动中途切换输入模式或撤销电脑输入授权，检查电脑鼠标按键已释放。重新连接后再点按，确认没有残留拖动。
16. 横屏和竖屏分别打开操控栏，放大画面后用「适应屏幕」复位。切到只读状态，确认仍能复位、收起控件和退出全屏。拉下再收起系统状态栏，检查操控栏位置和远程点按坐标。
17. 在测试编辑器中分别使用直接输入和「使用文字输入框」。展开键盘工具、打开「常用按键」、调整顺序并关闭，核对输入法恢复和未发送草稿。按一次 Tab，确认电脑端只响应一次。锁定 Ctrl 后收起工具，再打字确认已松键。恢复默认按键并重新进入远控。
18. 点预览下的延迟进入连接面板。横屏大字号下检查画质选项和分辨率是否同时可见。切换画质，展开「连接详情」核对测量项，复制诊断并确认内容不含连接地址、配对凭据和输入内容。
19. **工作目录传文件**。在两台电脑建立同名测试会话。向第二台的本机项目上传一个 13 MiB 文件，再选择 33 MiB 文件，调高默认上限后开始传输。核对相对路径和两端 SHA-256。点「保存原件」另存回手机，再核对摘要和文件大小。传输中断开第二台，确认第一台没有收到文件，重连后由用户决定是否重试。另在 SSH 项目检查 12 MiB 边界。

远程输入建议使用一个容易观察且无副作用的目标，例如切换 Desktop 当前测试页中的开关，再立即恢复。仅看到手机点击动画不能算通过；至少还要确认电脑鼠标位置、Desktop 路由或目标控件状态发生了对应变化。

首次测试建议手机和电脑处于同一 Wi-Fi。控制通道正常但画面黑屏时，不能简单判定 Relay 正常，因为控制通道和 WebRTC 媒体通道是两条独立链路。

## 7. 系统权限

### Windows

通常不需要独立的屏幕录制授权，但需要检查 Windows 防火墙或安全软件是否拦截 Electron。远程输入还需要 Desktop 设置中的输入开关处于开启状态。

共享主屏幕，在 100% 和 150% 显示缩放下分别检查画面中心和四角的点按位置。拖动窗口后快速抬手，确认释放位置与最后落点一致。退出再配对，复查输入是否仍能开启。

### macOS

在系统设置 → 隐私与安全性中允许 Desktop/Electron：

- 屏幕录制。
- 辅助功能。

授权后重新启动 Desktop。

### Linux

X11 使用 XTest。Wayland 通过系统的 ScreenCast 和 RemoteDesktop 授权。按以下步骤核对。

1. 电脑端在「共享桌面画面」选「选择整屏」，在系统选择器中选择主屏幕。开启远程输入，系统询问输入目标时选择同一块主屏幕。
2. 单显示器且系统能匹配画面尺寸时，手机应可选择「直接点按」。电脑日志中 `sourceKind=screen` 表示采集到整屏，输入授权完成后的 `pointerMode=absolute` 才表示直接点按可用。
3. 选择「仅共享窗口」，或在多台显示器上无法确认来源时，检查手机显示触控板说明。切换显示器配置后应撤销失效的映射，重新共享再检查。
4. 关闭自动共享，勾选记住后取消系统选屏。再次请求时仍应询问。仅共享窗口也应保留下次询问。

## 8. 采集日志

从当前时刻开始过滤 Android 远程链路，保留设备已有日志。

```powershell
& $adb -s $serial logcat -T 1 -v time 'Agent567Remote:I' 'org.webrtc.Logging:W' 'AndroidRuntime:E' '*:S'
```

预期的关键顺序是：

```text
native WebRTC signaling connected
native WebRTC offer received
native WebRTC remote description set
native WebRTC local description set
native WebRTC answer sent
native WebRTC video track attached
native WebRTC ICE state state=CONNECTED
```

保存截图：

```powershell
& $adb -s $serial exec-out screencap -p > .ai/remote-control/real-device-screen.png
```

不要把包含二维码、Pairing Secret、Resume Secret 或完整 WebSocket 目标的日志公开。
