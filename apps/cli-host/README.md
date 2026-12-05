# @567agent/cli-host

CLI and process composition roots around `@567agent/coding-agent`.

## What It Owns

- process entrypoint for the CLI app
- the `567-agent` and `567-agent-rpc` executable entrypoints (legacy `vetta*` aliases remain available)
- host-profile selection for Print, RPC, and IM RPC execution
- dedicated JSONL RPC sidecar entrypoint
- Node RPC Client and child-process lifecycle
- argument handoff into `coding-agent`

## Runtime Entry

All Agent commands use the single production runtime. IM capabilities are enabled by the host profile rather than a runtime selector:

```text
567-agent-rpc --mode rpc \
  --enable-host-bridge \
  --scenario im-claw \
  --session-dir <conversation-directory>
```

The dedicated RPC entry keeps stdout reserved for JSONL protocol frames; startup diagnostics use stderr. Historical
session files remain readable through the explicit pre-open import boundary, but they do not select a different runtime.

## What It Does Not Own

- agent behavior
- model/provider logic
- terminal UI primitives
- RPC wire semantics, validation, and command dispatch

## Who Depends On It

- shell users and packaging targets that want a dedicated CLI package

Desktop 嵌入 `runAgentRuntimeCli` 时可通过可选的 `streamFn` 注入宿主模型传输。该函数经 Runtime 组合口用于 RPC、IM 和 print 的模型调用；默认 CLI 继续使用内置流式传输，宿主负责其专用请求鉴权。

## 调用本机外部 Agent

先在终端安装并配置所需客户端，确保对应命令可以从 `PATH` 找到。然后使用独立的 `567-agent` CLI：

```bash
567-agent agents clients
567-agent agents run codex --cwd . --prompt "总结当前项目的目录结构"
567-agent agents list --client codex --cwd .
567-agent agents status TASK_ID
567-agent agents resume TASK_ID --prompt "列出值得先阅读的三个文件"
```

`run` 支持 DSH、Pi、Codex、Claude Code、OpenCode 和反重力。DSH 默认使用 `deepseek-official` 和 `deepseek-v4-flash`，可通过 `--provider` 和 `--model` 指定 SDK 路线。`resume` 沿用该任务原先的项目和路线。CLI 转发请求时保留客户端自己的工具权限设置，收到需要交互确认的请求时拒绝或取消。

需要在没有交互审批界面的环境中让反重力执行仓库只读审查时，可显式使用 `agents run antigravity --read-only`。该选项只对反重力开放，会同时启用反重力沙箱和显式权限旁路，并会记录到任务供后续 `resume` 使用。普通运行仍拒绝交互式权限请求。

运行输出为 JSONL。事件按每次执行编号，最终 `result` 包含任务 ID、客户端会话 ID、状态、可用的最终文本和错误。`list` 按项目目录分组，可用 `--client` 和 `--cwd` 筛选 567 Agent 创建的会话。`status` 可在另一个终端查询最后记录，执行过程中查到 `unconfirmed` 表示结果仍未确认。退出码 `0` 表示成功，`1` 表示失败，`2` 表示结果未确认，`130` 表示已取消。

脚本可在 `run` 和 `resume` 传入自己的 `--request-id UUID`。同一任务和请求 ID 使用相同输入重跑时，CLI 返回已记录结果。未确认的执行保留原记录，`resume` 仅对已确认可继续的会话开放。`--timeout-ms` 控制收到接收回执之后的等待时间，默认十分钟。按 `Ctrl+C` 请求中断。DSH SDK 缺少回合中断回执，因此关闭进程后仍可能报告 `unconfirmed`。

任务、提示词、有限长度的结果和子 Agent 恢复快照保存在 567 Agent 数据目录的 `agent-bridge/tasks-v1/`。Pi 的会话文件位于对应任务的专属目录。DSH 和 Codex 的原生历史由各自的客户端保存。

### 查看 Codex 原生会话目录

```bash
567-agent agents catalog codex --cwd .
567-agent agents catalog codex --cwd . --cursor NEXT_CURSOR
```

这条命令通过当前 Codex app-server 的索引查询当前账号在指定项目中的会话，保留原生分组与分页，仅返回会话元数据。它可用于查找独立在 Codex 中创建的会话。`agents resume` 接收 567 Agent 的任务 ID，由 `agents list` 返回。其他客户端的原生会话目录由桌面端跨 Agent 页面读取。

OpenCode 和反重力 CLI 支持通过 ACP 新建会话。`--model` 使用客户端公布的完整模型 ID。请求的模型不可用时，CLI 会在发送前报错。使用反重力时可以先运行 `agy models`，再用下面的命令指定模型。

```bash
567-agent agents run antigravity --cwd . --model gemini-4-hydrogen-high --prompt "只回复 OK"
567-agent agents status TASK_ID
```

独立 CLI 发起的反重力会话启用反重力的终端沙箱。`status` 读取本地任务记录。断线导致结果无法确认时，任务保持未确认且同一请求不会重复投递。

反重力和 OpenCode 的 ACP 回包提供本轮用量时，`run`、`resume` 和 `status` 的最终 `result` 包含 `usage`。其中可包含输入、输出、缓存读取、缓存写入、思考和总 Token 数。客户端明确返回的 `0` 会保留，缺少的字段会省略。折算价格时需按来源核对这些分档的含义。
