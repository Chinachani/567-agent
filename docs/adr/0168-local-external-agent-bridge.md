# ADR-0168：本机外部 Agent 的结构化执行与会话目录

状态：已实现本机 CLI 阶段。

## 背景

567 Agent 需要调用本机安装的 DeepSeek Harness、Pi 和 Codex。三个客户端的命令入口、会话身份、提示词回执以及终态不同。用户需要按项目找到任务，并在回合结果明确时继续同一会话。跨进程重试必须能区分回执丢失和已确认的失败。

## 决策

- `agent-bridge` 维护任务、会话、事件和客户端协议。CLI 宿主从系统 PATH 解析固定命令，通过专用 stdio 连接客户端。现成的 `trackNodeProcessTree` 负责退出与清理。各客户端按自己的配置运行，交互式授权请求会被拒绝或取消。
- CLI 将外部会话包装为原生 `SubagentChildHandle`，复用 `SubagentCoordinator` 的执行、终态和 generation 交付记录，以及 `SubagentRecoveryState` 的恢复接口。CLI 把快照写入独立任务记录。桌面原生会话继续使用原有 Conversation Document 持久化，客户端会话 ID 独立保存在任务记录中。
- 每次执行先以原子方式独占对应尝试序号，再启动客户端。确认接收之后继续等待协议终态。宿主重启、协议错误或超时导致结果无法确认时，保留 `unconfirmed`，同一请求 ID 的重试只查原记录。明确允许恢复时才打开上一轮的客户端会话并发送新的输入。
- 会话目录参考 Magpie 按客户端与项目查找会话的设计。受管目录按项目归组。Codex 原生目录通过 app-server 查询指定项目的索引，保留原生分组和页游标。关闭目录查询只会退出查询子进程。依据见 [Magpie 会话实现](https://github.com/yetone/magpie/tree/main/internal/sessions) 和 [Codex app-server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)。

## 取舍

逐客户端支持结构化协议需要单独适配回执和取消语义。统一走终端输出或模拟键盘虽然能覆盖更多客户端，但无法可靠地关联会话和回合、确认是否发送成功或避免重发。首阶段使用本机 CLI 作为可验收入口。SSH 宿主、聊天内的模型派遣和各客户端既有会话的接管还需要独立的授权与并发所有权设计。
