# 上游检查

统一检查清单包含 OpenVetta、ZCode、Kettu、Magpie 和 RustDesk。OpenVetta 用于跟踪兼容性，ZCode 用于产品和架构审查，Kettu 用于跟踪外部客户端协议、会话目录和投递恢复，Magpie 用于跟踪本机会话读取、消息详情和用量估算，RustDesk 用于跟踪远程输入、键盘组合和弱网恢复。检查仅生成增量报告。 [上游清单](./sources.json)

运行以下命令检查已登记上游的新提交。

```bash
bun run check:upstreams
```

检查程序读取固定基线，通过 GitHub commits API 核对目标提交的完整 SHA。目标与基线相同时跳过比较。其余情况使用已经核实的 SHA 调用 compare，避免检查期间分支移动。重命名前后的路径均参与目录匹配，同一项变更只计一次。

对于 `ahead` 的前向更新，如果 compare 返回的文件达到 300 项或缺少 `files`，检查程序会核对两端提交的目录树，递归读取完整条目，再按路径、对象 SHA、类型和文件模式比较。目录树被截断、缺失父目录或对象身份不符时，报告保留 `partial-update`。比较失败、分支落后或发生分叉时，也会给出不完整标记和可复核的链接。离线时报告跳过原因。

`sources.json` 的 `highValuePaths` 是复审优先级，不是全量清单。命中这些目录时状态标记为 `high-value-update`，输出最多列出 `UPSTREAM_FILE_PREVIEW_LIMIT` 个路径（默认 12 个）。ZCode 命中高价值路径后的审查清单见 [zcode-audit.md](./zcode-audit.md)，需要结合本地包边界、权限模型、协议兼容性和现有测试单独审查。

Kettu 的初始基线为 `0d22f24`。审查优先关注原生协议和兼容路径、项目与会话归属校验、稳定回执，以及断线后如何只读核对投递。Kettu 使用 AGPL-3.0，567 Agent 按客户端公开协议独立实现适配。 [Kettu 基线](https://github.com/KettuAI/Kettu/tree/0d22f24d89ddd704f0d925566e6bf67bac02b6c2)

RustDesk 的初始审查基线为 `669cb8ac`。审查优先关注 Android 软键盘与物理键盘分流、按键按下与释放配对、组合键映射、远程输入权限生命周期、屏幕坐标和弱网恢复。RustDesk 仅作为公开行为和协议边界参考，567 Agent 保持自己的 Compose、Electron、WebRTC 和配对实现，不复制其代码、素材或服务。 [RustDesk 基线](https://github.com/rustdesk/rustdesk/tree/669cb8ac62aa20d3626395877d7dd0357aec7ed2)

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
4. **协议层已做离线验证。** Kettu `547db5c2` 的 3 份 ACP v2、OpenCode 连接和服务器夹具共 86 项通过。ACP 覆盖单次双栈 `initialize`、严格 v1 降级、提示词早期回执和 `replay_complete`。567 的生产适配仍为 ACP v1。后续试点需要可确认的客户端版本或能力、按原请求持久化回执及只读恢复。OpenCode 原生 HTTP/SSE 可提供早期消息 ID、实时流及历史重同步。Kettu 当前适配要求 `>=2.3.2 <3.0.0`，主要使用回环监听、临时凭证、版本校验和可关闭的服务进程。567 可复用现有 JSON-RPC 处理 ACP，OpenCode 原生入口将优先评估回执及重同步，权限、终端、守护进程和额外会话操作按产品需要决定是否加入。 [Kettu ACP 夹具](https://github.com/KettuAI/Kettu/blob/547db5c28e709df7f9c6756c637ba2968821f593/src/agent-host/acp/v2/v2.test.ts) · [Kettu OpenCode 适配](https://github.com/KettuAI/Kettu/tree/547db5c28e709df7f9c6756c637ba2968821f593/src/agent-host/opencode)
5. **外部逐次审批与 ACP 断线核对已接入桌面。** 桌面只对可核对的活跃投递显示审批，默认关闭。Codex 绑定原线程、回合和操作，OpenCode ACP 绑定原会话和唯一活跃请求。断线后使用可验证的本机历史做只读核对。只有提交文本相同的历史仍保留未确认，避免重复发送。[外部审批与恢复边界](../adr/0169-desktop-external-agent-sessions.md)
6. **搜索索引、用量与费用估算已接入。** 搜索可定位到命中的消息。搜索和用量索引都复用未变化的会话，校验原生日志前缀后只解析追加段。分支操作、文件替换或不兼容的记录格式会交由完整历史读取器处理。搜索的正文缓存可从原文件重建，用量索引在应用重启后从历史重建。Codex 在模型和分档用量明确时使用公开基础费率离线估算，估算与客户端已记录的金额分别标明。
7. **历史范围与宿主恢复已接入。** Android 按有字节上限的分页读取远程历史，桌面切换分支时整体替换运行时投影。桌面进程退出后，下次启动可从日志重开会话，以及按请求编号核对先前的远程发送。搜索和用量的后台工作线程异常退出时，符合条件的读请求退避后只恢复一次。搜索已交付的结果和远程写请求均有各自的防重放检查。

发布或定期同步任务使用 `--strict`。此时任何更新、partial、截断或不可用结果都返回非零状态，便于把上游确认变成显式门禁：

```bash
bun run check:upstreams -- --strict
```
