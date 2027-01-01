# 上游检查

统一检查清单包含 OpenVetta、ZCode、Kettu、Magpie、RustDesk 和 FreeFall。OpenVetta 用于跟踪兼容性，ZCode 用于产品和架构审查，Kettu 用于跟踪外部客户端协议、会话目录和投递恢复，Magpie 用于跟踪本机会话读取、消息详情和用量估算，RustDesk 用于跟踪远程输入、键盘组合和弱网恢复，FreeFall 用于跟踪屏幕观察、UI 自动化、输入安全和计算机使用协议。检查仅生成增量报告。 [上游清单](./sources.json)

运行以下命令检查已登记上游的新提交。

```bash
bun run check:upstreams
```

检查程序默认从每个仓库上次人工复核的 `reviewed` 提交开始。缺少该字段时使用固定基线 `pinned`。运行 `bun run check:upstreams -- --from-pin` 可从固定基线重新比较。报告中的 `comparedFrom` 标明实际比较起点。复核结论写入下方记录后，手动推进 `reviewed`，保留原始基线。

程序通过 GitHub commits API 核对目标提交的完整 SHA。目标与比较起点相同时跳过比较。其余情况使用已经核实的 SHA 调用 compare，避免检查期间分支移动。重命名前后的路径均参与目录匹配，同一项变更只计一次。

对于 `ahead` 的前向更新，如果 compare 返回的文件达到 300 项或缺少 `files`，检查程序会核对两端提交的目录树，递归读取完整条目，再按路径、对象 SHA、类型和文件模式比较。目录树被截断、缺失父目录或对象身份不符时，报告保留 `partial-update`。比较失败、分支落后或发生分叉时，也会给出不完整标记和可复核的链接。离线时报告跳过原因。

`sources.json` 的 `highValuePaths` 是复审优先级，不是全量清单。命中这些目录时状态标记为 `high-value-update`，输出最多列出 `UPSTREAM_FILE_PREVIEW_LIMIT` 个路径（默认 12 个）。ZCode 命中高价值路径后的审查清单见 [zcode-audit.md](./zcode-audit.md)，需要结合本地包边界、权限模型、协议兼容性和现有测试单独审查。

Kettu 的初始基线为 `0d22f24`。审查优先关注原生协议和兼容路径、项目与会话归属校验、稳定回执，以及断线后如何只读核对投递。Kettu 使用 AGPL-3.0，567 Agent 按客户端公开协议独立实现适配。 [Kettu 基线](https://github.com/KettuAI/Kettu/tree/0d22f24d89ddd704f0d925566e6bf67bac02b6c2)

RustDesk 的初始审查基线为 `669cb8ac`。审查优先关注 Android 软键盘与物理键盘分流、按键按下与释放配对、组合键映射、远程输入权限生命周期、屏幕坐标和弱网恢复。RustDesk 仅作为公开行为和协议边界参考，567 Agent 保持自己的 Compose、Electron、WebRTC 和配对实现，不复制其代码、素材或服务。 [RustDesk 基线](https://github.com/rustdesk/rustdesk/tree/669cb8ac62aa20d3626395877d7dd0357aec7ed2)

FreeFall 的初始审查基线为 `4ddb9ab5`。FreeFall 的 Windows 和 Linux 客户端仍属于预览支持，567 Agent 只参考其公开的屏幕流、UI 元素定位、鼠标键盘控制、观察与执行分层、用户输入中断、紧急停止和高风险操作确认边界。567 Agent 继续使用自己的 Electron、TypeScript、WebRTC 和权限模型，不复制 FreeFall 的代码、素材或服务。 [FreeFall 基线](https://github.com/walidboulanouar/freefall/tree/4ddb9ab5ba59b7576f63ae4d8a7423344bd25bee)

## 2027-01-01 增量复核

本轮按 2.0.2 发布后记录的提交逐库比较。下表的文件数按两个提交的目录树差异计算。Kettu 的主分支包含重新整理的历史，功能复核同时比对与两端目录树一致的开发分支提交。采用项已进入 2.0.3 开发版。

| 上游与复核点 | 变动文件 | 567 Agent 的处理 |
| --- | ---: | --- |
| [OpenVetta d967c83f](https://github.com/openvetta/open-vetta/compare/1c5552d7ed6f5c100fe39db92009cb59df5ec97d...d967c83facc77d5e6457dd2883b8fc462252ed31) | 562 | 工作台分栏和独立布局、标签排序、文件树拖放和撤销、画布滚动、会话摘要缓存、服务商复制、GitHub 来源安装与更新、插件制作和发布、停用保存、工具参数校验。沿用 567 的能力市场、插件权限和品牌配置。 |
| [ZCode 82a618d4](https://github.com/zai-org/ZCode/tree/82a618d43999f50b22115cfba5d602ec2c6b9e8b) | 0 | 已对照上次审查提交，分支指向相同。 |
| [Kettu 6073550c](https://github.com/KettuAI/Kettu/compare/3dcbb083bb747ccd4ef57eda92e5eb0f00c2a66b...6073550c93e2ba4f1b87ed13b4b4338a9f74642b) | 1,442 | 独立会话窗口、逐题回答、长回复分批显示、表格与内联图、协作步骤和结果卡片、停止与重启恢复、SQLite 忙锁隔离、远程控制快慢请求分离。协作操作沿用项目授权和外部会话回执。 |
| [Magpie f7f7387e](https://github.com/yetone/magpie/compare/04e9d538c56d51efde0cff4a4111a3719db81776...f7f7387efef31755507354011a6c0d541d3f25a4) | 1,359 | DSH 增量会话列表、Codex 本地登录配置变化时失效目录缓存、日志与年度回顾、MCP 工具固定、目录条件请求、签名链接脱敏、OpenAI 工具格式转换和缓存计数。账号池调度与计费策略由服务端管理。 |
| [RustDesk 0e8cfbf5](https://github.com/rustdesk/rustdesk/compare/3d0d3fe01808a65e66735f472365967d047827c7...0e8cfbf58014652b21589ca1d21eb95dd99fd469) | 10 | 复查默认重点路径外的改动，改进 Wayland 符号组合键、X11 缩放坐标和 RandR 不可用时的屏幕核对。 |
| [FreeFall fa158a33](https://github.com/walidboulanouar/freefall/compare/97f98bf46f8c0a16b076d06df7ee9cda64954deb...fa158a33c32015ba89e0bc81e23e38678ca09824) | 359 | 屏幕工具等待控件出现或消失、输入目标与结果核对、重复操作拦截和观察结果复用。继续逐次确认输入，执行时复核当前授权。 |

本轮按 567 的客户端协议和工作流实现。第三方赞助目录、专用中继部署、账号自动轮换及依赖其他宿主 API 的界面扩展不适用于当前发行版。侧栏跟随会话定位项目，SSH 项目显示主机和目录。文件树区分外部复制和内部移动，撤销限能复核身份的本地文件和目录。独立只读窗口只接收绑定会话的快照和订阅，插件安装确认绑定包内容，MCP 授权完成后合并最新固定设置。

验证使用临时项目、模拟协议、隔离的 Electron 窗口和 Android 主机测试。实际多机控制、不同键盘布局、外部服务及付费模型仍需单独联调。

复查时 Magpie 又增加 4 个提交，涉及 249 个文件。桌面和 Android 的诊断输出补充私钥块、预共享密钥和 VPN 配置脱敏。其余改动为 Go 性能测试、macOS 窗口测试以及 Bun 插件进程专用的请求体分帧。567 插件网络接口直接传 JSON 和表单，沿用现有传输协议。 [Magpie 追加复核至 ff6094cf](https://github.com/yetone/magpie/compare/f7f7387efef31755507354011a6c0d541d3f25a4...ff6094cf53cab5c681cae19eea56d701cefbd6c3)

## FreeFall 屏幕控制审查

FreeFall 的可迁移设计包括屏幕变化检测、截图与观察编号绑定、过期坐标拒绝、目标窗口或进程绑定、敏感字段清理、用户输入中断、双击 Escape 紧急停止，以及将发送、删除、支付和密码输入列为需要额外确认的操作。它在 Windows 使用 UI Automation，在 Linux 覆盖 X11、Wayland Portal 和 AT-SPI。567 Agent 已接入主屏单次截图、观察编号、前台窗口与画面复核、输入逐次确认、双击 Esc 停止，以及绑定当前前台窗口的 `screen_locate` 元素查询。Linux 元素查询依赖系统的 Python GObject Introspection 与 AT-SPI 运行时，依赖缺失、图形会话缺失或 D-Bus 不可用时安全返回空结果。 [本机屏幕控制边界](../adr/0173-screen-observation-and-control.md)

## 2026-12-14 上游复审

下表记录本次扫描相对固定基线的差异。前四个仓库通过递归目录树补全，RustDesk 的文件列表来自 compare。条目数按文件差异统计。每一行的链接均指向核对过的提交。

| 上游 | 变更条目 | 567 Agent 的处理 |
| --- | ---: | --- |
| [OpenVetta `0262ce00`](https://github.com/openvetta/open-vetta/tree/0262ce008df3312750ac2a471fab3bb43742988c) | 1,877 | 继续评估附件转存、会话忙碌状态和能力市场生命周期。转存时须验证会话和工作区归属。 |
| [ZCode `82a618d4`](https://github.com/zai-org/ZCode/tree/82a618d43999f50b22115cfba5d602ec2c6b9e8b) | 1,316 | 已为配置解析错误标出 `phase: "resolve"` 和 `retryable: false`。供应商名称中的 429、503 等数字不会触发网络重试。 |
| [Kettu `a4015eeb`](https://github.com/KettuAI/Kettu/tree/a4015eeb874fe18e44fc18af8c0ce229381b7bbc) | 3,538 | 重点复审冷启动时序、多中继恢复、凭据轮换和离线主机的重试间隔。下一步在双机断线恢复中核验设备指纹、回执与附件归属。 |
| [Magpie `bf697c79`](https://github.com/yetone/magpie/tree/bf697c7973b03bccacb285e441de9dfd6ac89559) | 5,247 | 复审了未列入目录的分组模型、日志尾部增量读取和独立生图模型。新增 9 个提交还涉及音视频输入能力、窗口工作区和分组解析。候选方案需同时核对模型提供方和中继的实际输入能力，保持绘图与对话模型隔离。 |
| [RustDesk `1499419e`](https://github.com/rustdesk/rustdesk/tree/1499419e7a581c9cdb9be0ce96a536d069deefce) | 236 | 参考高精度滚轮的细分累计，在 567 端独立修复 X11 漏滚。先累计原始逻辑单位，再换算整格。已覆盖 Windows 倍率和方向切换。Linux 整屏恢复采用系统授权令牌，见 [ADR-0172](../adr/0172-wayland-screen-restore.md)。 |

## 此前复审

Codex、Gemini 4 Hydrogen 和 GLM 5.3 Flash 分别核对了上游候选及 567 的调用链。Gemini 通过 567 CLI 的反重力 ACP 适配器审阅开源片段。OpenVetta 和 Kettu 的 GitHub 比较超过 300 条文件上限，提交数及路径数以完整 Git 差异为准。

| 上游范围 | 接入与复核结论 |
| --- | --- |
| Kettu `0d22f24` → `0b625fe`（42 个提交，339 个路径） | `8ce1e30` 的 MCP 动态目录按公开协议独立接入，支持分页、单次共享刷新、失败保留、回合租约及连接关闭。Antigravity 恢复读取同一会话通知的模型信息，权限模式由外部客户端决定。CLI 发现已有平台路径回退，Pi 每次调用读自身配置。`0b625fe` 的 speed 列表和子会话首次发送队列属于 Kettu 的会话管理，567 直接消费外部会话的模型配置与回合回执。参考 `fcf6dd9` 后，Windows 本地 PTY 改用单次公开关闭调用。强制终止 ConPTY 进程树仍需验证进程身份及整套退出时序。 |
| Kettu `0b625fe` → `daffe16c`（1 个提交，3 个路径） | 三方复核了启动白屏对应的 React #185 快照循环。567 的跨端主机列表、SSH 设置和用量页在查询完成后更新组件状态，智能体模式订阅读取既有缓存引用。这些路径无需增加派生快照缓存。 |
| RustDesk `669cb8ac` → `0f65927`（187 个路径） | `shortcut_model` 的按会话快捷键注册和平台过滤、Android 软键盘与物理键盘分流、输入释放和主机端锁定状态管理值得持续参考。567 保留现有 `vetta-input-v1`，先补常用键可见性、Linux X11 绝对触控声明和跨平台功能键映射。剪贴板通道、主机平台能力协商和组合键掩码列入后续协议阶段，需真机矩阵验证。 [RustDesk 对比](https://github.com/rustdesk/rustdesk/compare/669cb8ac62aa20d3626395877d7dd0357aec7ed2...0f65927e914926571774a5773acc1f61029a8745) |
| OpenVetta `3a0c1477` → `8c8c39a5`（328 个提交，1283 个路径） | 接入 `c06d02e3` 配置热重载、`8e6d9dfe` Claw 显式选模、`60075a4f` 首发切换回滚、`245f0dc4` 团队预设容错、`b4410842` 旧会话路径去重、`223a8c6a` 无模型查看历史、`59f12423` 跨盘符画布、`9741f73a` 主窗导航拦截。更新源错误与旧会话打开失败已有可见恢复。上游的品牌、云端路由、全局快捷键和兄弟项目免确认读取依赖不同的产品或权限约定。 |
| ZCode `a4b4445` | 相对已登记基线没有新提交。继续使用现有适配审计。 [ZCode 适配审计](./zcode-audit.md) |

后续审查继续优先验证 567 的已保存会话模型、用户授予的权限、投递回执与工作区归属。Git 比较范围只表示已检查的增量，接入状态以本表与回归测试为准。

## 2026-12-29 增量复核

下表以 12 月 20 日的记录为比较起点，按 567 实际使用的功能筛选。提交范围表示检查过的增量，具体采用情况见最后一列。

| 上游 | 对比范围 | 采用情况 |
| --- | --- | --- |
| OpenVetta | `4cf1dd18 → 6e890853` | 参考 `db75fa54`，四类适配器区分参数预览和最终解析，OpenAI Chat 并行调用按序号累积。567 遇到无效参数结束本次请求，由用户重试；不自动重放工具。参考 `738f867e`，主窗口崩溃后限次重载，托盘窗口下次显示再恢复。能力市场沿用独立 v2 分页目录和后台更新，已验证超过 10 万条的浏览路径。未引入蜂群会话模型；上游 `8f3d43d4` 的 stdio 空闲回收后被 `78dba456` 撤回，未采用。 |
| Kettu | `32997332 → 3dcbb083` | 复核 v0.2.0 时钟偏移和旧端恢复策略。567 不按对端墙钟判定握手有效性。桌面按每次建连隔离旧帧、关闭和握手回调，Android 主动断开或更换设备后忽略旧尝试。沿用现有事件游标和协商机制。 |
| RustDesk | `085b7a10 → 3d0d3fe0` | 对照 `1037c225` 复核浮动鼠标。现有布局按挖孔区、系统栏和实际可用尺寸约束位置，无定时折叠；新增 Android 设备回归验证长按中隐藏控件仅释放一次且不会误点击。 |
| Magpie | `58c86a4d → 93caa870` | 对照 `5ac6a95b`、`48fc0de9`。现有本地会话用量按文件身份、长度、纳秒级修改与状态变更时间复查，限制单会话、快照字节数和结果行数。沿用本地索引；时间戳粒度完全相同的文件系统仍有局限。 |
| FreeFall | `67d37571 → 97f98bf4` | 对照 `6a7010af` 复核过期画面和焦点变化。现有屏幕控制用单调时钟限制 30 秒有效期，执行前复核显示器和焦点；继续沿用本地授权与输入路径。 |
| ZCode | `82a618d4` | 与上次复核相同。 |

同日再次核对 6 个上游，Magpie 从 `93caa870` 更新到 `033d72c3`。参考 `371df6c9` 的模型用途声明，桌面端和 Android 会识别接口返回的 `serves`、输出类型和上游模型 ID，将向量化、重排专用模型排除出对话和绘图列表。名称和元数据都无法确认用途时保留原有选择。其余四项涉及 macOS 空间、测试等待及 Skydive 服务内部的 WebRTC 队列与异常处理，567 继续使用现有原生传输。[增量](https://github.com/yetone/magpie/compare/93caa870...033d72c3) · [模型用途声明](https://github.com/yetone/magpie/commit/371df6c9)

### Magpie 的 12 个后续提交

| 提交 | 567 Agent 的处理 |
| --- | --- |
| `1f474cb6`、`5dd854b5` | 反重力使用 ACP。按调用 ID 合并交错的开始、增量、结束事件，连续搜索期间保留活动状态。回归覆盖 v1 回复、v2 插入回执及空闲事件、取消和断开。 |
| `e4fb8d5c` | 桌面和手机解析 `magpie_chat_office` 与 `capabilities.input.office`。桌面 Chat Completions 按本次文件选择授权发送原件，手机直连按模型能力选择原件或提取文字。上游模型 ID 变化后重新判定。 |
| `912fd2dd` | 将大文件分片用于已配对电脑的工作目录传输。用户手动选择文件和目标位置，单个最大 1 GiB。Magpie 的自动 WebDAV 同步属于其独立资料库。 |
| `1806ceb5`、`a8bd2889` | 外部客户端的模型和思考强度按原始 ID 去重并限制长度。双端同名模型显示分组或路由，桌面同名会话的显示标签与真实标题分开。 |
| `fa6e10f5`、`d3cacf08` | 设置搜索复用索引，桌面文字留足字形高度，手机模型列表支持大字和短屏滚动。 |
| `331a80c6`、`d2b95302`、`8619ce9e`、`e7b6abce` | 分别涉及 Magpie 的 Windows 测试夹具、自建网关版本归属、短期密钥管理和指令库导入。567 使用独立的客户端版本、账户和记忆配置，缺少对应的运行路径。 |

之后的 `d736b89c` 与 `a708800e` 涉及 Windows Git 元数据解析和 WorkBuddy 免费额度路由。567 的受管工作区通过 Git 命令查询公共目录，客户端没有对应的额度调度器。 [12 项比较](https://github.com/yetone/magpie/compare/033d72c3...d3cacf08) · [后续比较](https://github.com/yetone/magpie/compare/d3cacf08...a708800e) · [工作目录传输约定](../adr/0165-task-results-drafts-and-explicit-file-handoff.md)

最后复核至 `04e9d538`。567 的 Codex Responses WebSocket 客户端按收到的顺序解码，限制等待处理的帧数和字节数，复用的空闲连接最多 32 条。覆盖混合二进制和文本消息、提前断开、超限停止、并发和空闲回收。其余四项涉及 Magpie 网关按小时保留拒绝记录、向多个外部客户端分发技能、WebKit 测试路由、记忆式脱敏器。567 的能力来源按本机安装范围处理同名技能，诊断沿用本地脱敏规则。 [5 项比较](https://github.com/yetone/magpie/compare/a708800e...04e9d538)

### OpenVetta 0.6.78

- Git 面板在未跟踪项超过 1,000 个时按目录折叠，命令输出超限会降级。部分列表仅允许操作明确列出的文件。
- 命令菜单复用侧栏的会话目录，只保留最近六项。能力页继续使用独立的目录加载和批量更新流程，侧栏复用已计算的更新数量，归零隐藏。新会话的「不指定项目」已有首项入口。
- 明暗切换完成页面过渡后同步原生窗口，连续选择以最后一项为准。常驻运行提示按 100 毫秒步进，对齐同屏动画，响应系统减少动态效果偏好。
- 567 采用现有主题与应用图标设置。上游随插件分发应用图标、指定气泡配色和图标选择舞台依赖其新版插件合同。保留 567 现有 SDK 与发布版本。 [0.6.78 比较](https://github.com/openvetta/open-vetta/compare/6e890853...1c5552d7)

## 2026-12-20 自动扫描

本次扫描使用固定基线和 GitHub 提交 API。扫描只更新审查结论，不自动移动基线，也没有直接合并上游代码。

| 上游 | 最新提交 | 状态 | 本轮高价值方向 | 当前处理 |
| --- | --- | --- | --- | --- |
| OpenVetta | `4cf1dd18` | `high-value-update` | CLI 会话装配、工具环境、能力市场生命周期 | 保留当前 567 实现，后续核对 CLI 工具注入和市场刷新边界 |
| ZCode | `82a618d4` | `high-value-update` | 模型失败分类、流式超时、请求退避、推理历史归一 | 已补错误码与安全诊断合同、`Retry-After` 多格式解析、Codex 显式重试上限、流式超时和空响应最多一次恢复。推理历史归一继续使用现有签名修复链路 |
| Kettu | `32997332` | `high-value-update` | ACP 自动权限分级、后台等待识别、上下文与命令跟踪 | 已接入 ACP 等待用户、等待外部客户端和恢复运行状态，任务落盘 Schema 与桌面活跃状态同步。Kettu 的 transcript 尾部核对仍待按客户端版本单独验证 |
| Magpie | `58c86a4d` | `high-value-update` | OpenCode 模型发现、配置旁插件、会话目录与用量索引 | 评估模型列表离线保留和本地配置来源合并，暂不改写用户配置文件 |
| RustDesk | `085b7a10` | `high-value-update` | 功能键释放、键盘状态、软键盘分流、高精度滚轮 | 已复核现有按键释放、滚轮累计和屏幕自适应实现。剩余差异集中在 Android 软键盘与物理键盘矩阵，需要真机验证后再改协议 |
| FreeFall | `67d37571` | `high-value-update` | 屏幕观察和 UI 自动化 | 已复核会话所有权、目标窗口绑定和可访问元素表，并独立接入 `screen_locate`，没有复制上游代码 |

本轮没有改变 `sources.json` 中的固定基线。已完成 ZCode 和 ACP 等待状态的定向回归，RustDesk 与 FreeFall 继续保持独立实现。上游基线仍需在确认适配范围后再移动。

## 2026-12-20 复核补充

自动扫描在第一次读取 GitHub 提交接口时遇到限流，随后重新执行已取得完整结果。FreeFall 最新提交为 `67d37571`，其中的会话所有权、目标窗口绑定和可访问元素表与 567 的权限模型相容，已独立接入 `screen_locate`，没有复制上游代码。Magpie 最新提交为 `58c86a4d`，本轮没有发现需要改变 567 会话索引合同的新增能力。RustDesk、Kettu、OpenVetta 和 ZCode 仍按前述最新提交继续复审。

画布参考 OpenVetta `e50fefaf` 和 `08b673f2`。567 使用实际挂载的会话来决定标签卡归属，保留前台自动打开，也允许后台截图和导出单独使用设计引擎。关闭画布时，仍在使用引擎的工具可以完成操作。

## Magpie 本机会话与用量审查

Magpie 的初始基线为 `0d898421`，许可证为 MIT。Gemini 4 Hydrogen 通过 567 CLI 和反重力 ACP 审查了本机会话、分档用量和消息详情。567 已经支持 OpenCode V1/V2 的 SQLite 迁移、本地反重力项目匹配，以及 Codex、DSH、Pi 和 Claude Code 的原生历史入口。本轮在现有的只读项目范围内补上反重力日志尾部读取和步级用量，并让 OpenCode 消息详情显示原始模型、时间、分档 Token 与客户端保存的正数美元金额。 [Magpie 本机会话实现](https://github.com/yetone/magpie/tree/0d898421d44e556b4162046aae2bfd199f90055d/internal/sessions) · [OpenCode 费用实现](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/usage.ts)

Magpie 按客户端口径、模型及日期合计用量，并区分部分合计和未知价格。567 当前提供可核对的消息级证据。OpenCode 的费用字段可能存放供应商报价或客户端按价目表计算的金额，零值也可能来自缺少价目。反重力 ACP 的 `session/prompt` 返回本轮用量，`usage_update` 报告会话上下文使用情况。两条通道分别保留自己的口径。会话总费用需要逐请求的供应商、模型和有效价目，还需要处理 Codex 分支复制和子会话费用归属。 [Magpie 用量实现](https://github.com/yetone/magpie/tree/0d898421d44e556b4162046aae2bfd199f90055d/internal/usage) · [ACP 会话协议](https://agentclientprotocol.com/protocol/prompt-turn)

同一测试会话的 Gemini 4 Hydrogen 首轮和两次续聊都明确上报缓存读写为 `0`，反重力本地日志的缓存读取一致。桥接修复后的第三轮已通过另一个 CLI 进程读回原始用量。Gemini 建议会话求和保留已知金额的覆盖范围，只读尾部或有未知项时标为部分统计。

首次登记时发现 `0d898421` 至 `fd01254d` 的增量。`7d90a149` 的 Codex 子会话计数和费用归属值得在实现会话费用汇总时复审。`9434c5d8` 配置的是 Magpie 自有 OpenCode 网关提供商的请求协议，567 的跨端调控通过 ACP 连接由用户配置的客户端。 [上游对比](https://github.com/yetone/magpie/compare/0d898421d44e556b4162046aae2bfd199f90055d...fd01254d130dfa9f31819fdde415b5ba7aac1dd5)

## Kettu 与 Magpie 增量候选

本轮与 Gemini 4 Hydrogen 核对了 Kettu `daffe16c` 至 `547db5c2` 的 6 个提交、43 个路径，以及 Magpie `0d898421` 至 `4ebc1da2` 的 12 个提交、64 个路径。OpenVetta 和 ZCode 与已登记基线一致。检查继续使用现有基线。 [Kettu 对比](https://github.com/KettuAI/Kettu/compare/daffe16cf3e4e81280c708ec1a1e2c7722f9034d...547db5c28e709df7f9c6756c637ba2968821f593) · [Magpie 对比](https://github.com/yetone/magpie/compare/0d898421d44e556b4162046aae2bfd199f90055d...4ebc1da2be2de9f5d6307306bfcd67c6ffe3e05a)

1. **MCP 结构化结果已接入。** [`mcp-tool-result-policy.ts`](../../packages/runtime-mcp/src/tools/mcp-tool-result-policy.ts) 对缺少非空文本块的结果投影 `structuredContent`。超限时复用附件和 UTF-8 安全截断。模型可读附件会移除协议层 `_meta`，MCP App 桥接仍收到原生结果。 [Kettu 提交](https://github.com/KettuAI/Kettu/commit/78b5c6549d551db7e488c35a1cc7e9fc1947a117)
2. **停用或移除客户端后可查看历史。** 「历史客户端（只读）」使用既有项目索引和本机历史读取器校验已保存会话，按原登记主机、项目和原生会话身份读取最近投递。实时目录和发送仍要求已启用接入。Windows `Path`、Claw 短暂重连时的渠道显示和折叠已结束子代理可另行评估。 [Kettu 历史提交](https://github.com/KettuAI/Kettu/commit/2b83d3e6ac2720b15acf8caec2149c6ebb821aa6)
3. **Codex 回合用量与子代理归组已接入。** `thread/tokenUsage/updated` 通过线程和回合匹配单次请求增量，避免把线程累计重复计入。历史优先使用原生 `token_usage_record` 的线程、回合及响应 ID，旧格式只接受可归属的计数。父子关系在当前账号与项目内从索引分页读取，扫描设有上限。详情可切换主会话和含子代理的用量。截断、无记录和无法归属的数据影响覆盖标记。Codex 没有提供可核实的金额或计价档位时显示 Token 和费用不可核实。 [Magpie 归组提交](https://github.com/yetone/magpie/commit/7d90a1493e26a50e2b20323a5f6267ca2cb3efc6) · [Codex 通知合同](https://github.com/openai/codex/blob/33aab1f2c6d14a2caf30450a73e5f4cbbf2117ba/codex-rs/app-server-protocol/src/protocol/v2/thread.rs) · [Codex 记录合同](https://github.com/openai/codex/blob/33aab1f2c6d14a2caf30450a73e5f4cbbf2117ba/codex-rs/protocol/src/protocol.rs)
4. **协议层已做离线验证。** Kettu `547db5c2` 的 3 份 ACP v2、OpenCode 连接和服务器夹具共 86 项通过。ACP 覆盖单次双栈 `initialize`、严格 v1 降级、提示词早期回执和 `replay_complete`。当时 567 的生产适配使用 ACP v1，后续已支持双栈协商和本机投递核对。OpenCode 原生 HTTP/SSE 可提供早期消息 ID、实时流及历史重同步。Kettu 当前适配要求 `>=2.3.2 <3.0.0`，主要使用回环监听、临时凭证、版本校验和可关闭的服务进程。567 可复用现有 JSON-RPC 处理 ACP，OpenCode 原生入口将优先评估回执及重同步，权限、终端、守护进程和额外会话操作按产品需要决定是否加入。 [Kettu ACP 夹具](https://github.com/KettuAI/Kettu/blob/547db5c28e709df7f9c6756c637ba2968821f593/src/agent-host/acp/v2/v2.test.ts) · [Kettu OpenCode 适配](https://github.com/KettuAI/Kettu/tree/547db5c28e709df7f9c6756c637ba2968821f593/src/agent-host/opencode) · [567 的协议协商与回合判定](../adr/0169-desktop-external-agent-sessions.md#取舍)
5. **外部逐次审批与 ACP 断线核对已接入桌面。** 桌面只对可核对的活跃投递显示审批，默认关闭。Codex 绑定原线程、回合和操作，OpenCode ACP 绑定原会话和唯一活跃请求。断线后使用可验证的本机历史做只读核对。只有提交文本相同的历史仍保留未确认，避免重复发送。[外部审批与恢复边界](../adr/0169-desktop-external-agent-sessions.md)
6. **搜索索引、用量与费用估算已接入。** 搜索可定位到命中的消息。搜索和用量索引都复用未变化的会话，校验原生日志前缀后只解析追加段。分支操作、文件替换或不兼容的记录格式会交由完整历史读取器处理。搜索的正文缓存可从原文件重建，用量索引在应用重启后从历史重建。Codex 在模型和分档用量明确时使用公开基础费率离线估算，估算与客户端已记录的金额分别标明。
7. **历史范围与宿主恢复已接入。** Android 按有字节上限的分页读取远程历史，桌面切换分支时整体替换运行时投影。桌面进程退出后，下次启动可从日志重开会话，以及按请求编号核对先前的远程发送。搜索和用量的后台工作线程异常退出时，符合条件的读请求退避后只恢复一次。搜索已交付的结果和远程写请求均有各自的防重放检查。

发布或定期同步任务使用 `--strict`。此时任何更新、partial、截断或不可用结果都返回非零状态，便于把上游确认变成显式门禁：

```bash
bun run check:upstreams -- --strict
```
