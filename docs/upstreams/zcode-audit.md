# ZCode 适配审计

已落地的改进包括命令面板近期会话和正文命中，以及共享模型流与 Android 手机直连的首段等待、流中超时、空响应恢复和请求退避。共享 Node 命令宿主也已接入进程树终止。Linux 上用真实多级进程树验证，Windows PID 复用用模拟系统进程表验证。 [ZCode a4b4445](https://github.com/zai-org/ZCode/tree/a4b4445141eb7d3b3e99eada9292775383bfc44e) · [上游检查](./README.md)

| 优先级 | 候选与接入位置 | 验收条件 |
|---|---|---|
| 1（已接入） | 进程树终止。参考 ZCode 的 `packages/services/src/process/processTreeTerminator.ts`，落在 `packages/runtime-node/src/coding/host/process-tree.ts`。 | 普通取消先请求退出，宽限期后强制终止。Windows 对根进程与已识别的后代校验创建时间，执行信号时复核系统句柄。仍需 Windows 真机验证。 |
| 2（已接入） | 同模型签名失效恢复。参考 ZCode CLI 的 `packages/adapters/src/model/reasoning-history-normalization.ts`。 | 共享端覆盖 Anthropic Messages、Bedrock Converse 上的 Claude、Gemini Developer API、Vertex AI、Cloud Code Assist，以及 OpenAI、Azure、Codex Responses。Android 直连 Responses 也按服务、分组、模型和协议隔离回放签名。仅在明确拒绝、尚未输出内容且未报告用量时修复一次，成功后随回复持久化恢复边界。旧记录继续兼容，工具调用和工具结果保持成对回放。 |
| 3（已接入） | 跨端恢复未确认的远程发送。参考 ZCode 的 `pendingCommandRegistry.ts`，在 Android 远程会话网关复用已有的 `session.turn.read`。 | 桌面按配对设备和请求编号保存受理状态，应用重启后可以核对并续接已受理的任务。状态无法确认时保留原请求并等待核对，避免自动重发。 |
| 4（已接入） | 受管 Worktree 和回合级文件回退。参考 ZCode 的 `managed-worktree-tasks` 与 `gitCheckpointService.ts`，接入桌面项目「会话协作 → 独立工作区」和工作台「修改 → 按回合恢复文件」。 | 写任务按工作目录调度。运行中、排队中、有未保存文件或独有提交的 Worktree 受移除保护。回合恢复先预览增改删，再逐文件确认并跳过后来发生冲突的内容。Linux 真实 Git、桌面 Runtime 工具回合与组件回归已验证。Windows、macOS 桌面客户端尚待实测。 |

## 2026-12-20 第一阶段复核

本轮按照 ZCode 的模型调用审计清单复核了共享 AI Runtime、桌面模型流和 Android 直连复用路径。能够复用的部分已经落地，尚未验证的客户端行为仍保留在风险项中。

| 方向 | 已落地内容 | 证据与边界 |
|---|---|---|
| 模型错误分类 | `normalizeProviderError` 现在区分认证、权限、计费、上下文溢出、模型不存在、无效请求、限流、超时和传输失败。供应商错误码优先参与判断，配额耗尽不会因为 HTTP 429 自动重试。 | `packages/ai/test/provider-error.test.ts` 覆盖 37 项。错误合同保留安全的响应头、请求 ID、阶段、供应商码和截断后的响应体预览。 |
| `Retry-After` | 共享错误合同读取 `retry-after` 秒数和 HTTP 日期，也读取 `retry-after-ms` 与 `x-ratelimit-reset-after`。Google、Gemini CLI 和 Codex 的显式 Provider 重试使用供应商等待时间，并受 `maxRetryDelayMs` 限制。 | Codex 的请求重试新增了 `Retry-After`、上限和取消测试。没有显式开启 `maxRetries` 时仍由上层负责重试。 |
| 流式首段与空闲超时 | 共享流在建立连接和首个活动事件上使用首段超时，输出开始后使用事件间空闲超时。超时会中止底层请求并生成结构化 `AI_TIMEOUT`。 | 仅在没有输出前允许上层按策略处理。已经产生文本、思考或工具输出后不切换备用模型，也不重放当前回合。 |
| 空响应恢复 | 只有终态为 stop、没有文本、工具输出和计量用量的响应才允许重试。默认最多一次，并在重试前等待退避时间。签名修复与空响应恢复不会在同一回合叠加。 | `packages/ai/test/model-runtime-architecture.test.ts` 覆盖成功恢复、达到上限、取消等待和部分输出后禁止重放。 |
| ACP 后台等待 | ACP 在收到文本后又收到 `usage_update`，且没有待处理工具时，经过稳定窗口才报告 `waiting_external`。工具审批报告 `waiting_user`，后续活动会恢复 `running`。 | 任务持久化 Schema 已接受两个等待状态，桌面投影会把它们视为活跃状态。当前没有把 Kettu 的 `transcript.jsonl` 尾部读取器直接移入 ACP v1，仍需按具体客户端版本验证。 |

本轮没有把普通网络错误自动重发到用户会话。重试只发生在已有 Provider 重试合同或明确的空响应恢复路径中，避免长上下文在未知状态下重复计费。

针对性验证命令如下。

```bash
bunx vitest run \
  packages/ai/test/provider-retry-policy.test.ts \
  packages/ai/test/provider-error.test.ts \
  packages/ai/test/model-runtime-architecture.test.ts \
  packages/agent-bridge/test/client-adapters.test.ts \
  packages/agent-bridge/test/process.test.ts \
  packages/agent-bridge/test/node-line-process.test.ts
```

上游更新涉及进程、存储或权限时，同时复核文件锁与损坏恢复、Stdio 握手和关停、远控回放背压、SSH 部署锁、CA 合并、插件事务激活和 Worktree Hook 信任。每项适配按本地调用链和权限边界验证。
