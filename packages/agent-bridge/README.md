# Agent Bridge

`@567agent/agent-bridge` defines external coding-agent targets, tasks, sessions,
sequenced events, and the structured stdio ports used by the CLI and Desktop. The host
selects the executable and owns process lifetime and durable task records. Each
client uses its own existing account and model configuration.

| Client | Launch | Turn settlement | Cancellation |
| --- | --- | --- | --- |
| DeepSeek Harness | `dsh --profile sdk` | Correlates the input with the SDK inbox receipt, then reads the session's final turn outcome at idle. | Stops the owned process tree and reports `unconfirmed` when the SDK cannot confirm interruption. |
| Pi | `pi --mode rpc` | Waits for `agent_settled`, including retries. A prompt handled by an extension can complete without a model turn. | Sends `abort` and waits for settlement. |
| Codex | `codex app-server` | Correlates events by both thread and turn IDs, including events arriving before the admission response. | Sends `turn/interrupt` with the admitted turn ID and waits for its status. |
| Claude Code | `claude -p --input-format stream-json --output-format stream-json --verbose` | Reads the process result event. | Stops the connection and preserves an unconfirmed result when the process did not settle. |
| OpenCode | `opencode acp` | Uses the ACP prompt stop reason. | Sends `session/cancel` and waits for a protocol result. |
| Antigravity | `agy acp` | Uses the ACP prompt stop reason and reports the CLI account quota notice as a failure. | Sends `session/cancel` and waits for a protocol result. |

Use clients that implement the current [DSH SDK protocol], [Pi RPC events] and
[Codex app-server protocol]. The CLI examples and task recovery behavior are
in the [CLI host guide](../../apps/cli-host/README.md).

The Desktop cross-agent workflow and SSH delivery rules are described in
[ADR-0169](../../docs/adr/0169-desktop-external-agent-sessions.md).

Model catalogs may include per-model reasoning choices (Codex) or session
reasoning choices (ACP). The desktop forwards an optional reasoningEffort to the
executor. Codex validates it against the effective model and sends turn/start.effort.
ACP applies and confirms its advertised thought_level select before prompting,
using the updated configuration after any model switch. Unsupported choices fail
before sending a prompt. Omitting the field follows the client's configuration.
Existing persisted delivery records do not require this optional field.

ACP and Codex catalogs keep distinct IDs even when their labels match. The bridge
accepts model IDs up to 512 UTF-16 units and effort IDs up to 128, keeps up to 32
unique effort choices, and shortens display labels to 256 units at a character boundary.

Live ACP tools are tracked by call ID across sequential searches and interleaved
updates. A pending tool keeps the turn active. Explicit interactions enter the
waiting-for-user state. Terminal replies, cancellation and disconnect settle each
delivery once, with partial output retained for inspection.

ACP v1 settles a delivery through the original `session/prompt` response. ACP v2
requires a `messageId` insertion receipt and an `idle` event following turn activity
or a matching user message echo. The bridge stops collecting foreground output
at that boundary, even if the receipt arrives later.

After a disconnect, Desktop can explicitly inspect the selected local client's saved
history and record the check on the original delivery. The check preserves the
original outcome and partial reply. It opens no ACP process and sends no prompt.

`executeAgentTask` accepts an optional `requestApproval(request, signal)` handler.
Without it, incoming approvals are declined. The host presents the supplied details
and decides whether to allow the exact operation once. The signal is aborted when
an outstanding approval expires, is withdrawn, or loses its live turn or connection.
Read-only recovery never reopens an approval or sends another prompt.

Desktop ACP permissions have three host-controlled modes. `review` automatically
accepts only a verified read-only file request inside the selected project, while
commands and changes still use the host approval UI. `ask` presents every supported
operation to the user. `deny` declines external operation requests. ACP responses
always use the `allow_once` option ID advertised by the server, so adapters may use
any valid identifier instead of a fixed `once` string.

An existing Codex thread must pass project and directory checks before the bridge
requests the `on-request` policy at turn start. The bridge resumes the thread with
the existing read-only settings. It can review ordinary commands in the verified
working directory when the environment ID is omitted, null, or `local` (the
reserved local execution environment of the app-server process). File change
review requires complete changes from a matching live `fileChange` item.

OpenCode ACP v1 approval requires an existing session and a host-supplied
directory check. When resume omits `cwd`, the bridge can verify an explicit
directory for the same session through `session/list`. Ordinary sends keep their
existing compatibility if that evidence is unavailable. The supported approval
shapes are a pending, named shell (`shell` or `bash`) or `read` call with complete
structured input, plus a unique `allow_once` choice. The bridge declines child
session asks, summary-only asks, background shell requests, and other ACP tool
shapes. Antigravity approvals still return the default denial.

The OpenCode wire shape was checked against the upstream 2.4.3 source at
`7cea5575503538928298ed31b50f7adf288d3134`. The [permission builder] emits
`name` and `rawInput` for tool-associated permissions, the [tool mapper] fills
the shell `cwd` when absent, and the [upstream permission tests] cover shell
and read inputs. The [ACP service] supplies explicit session directories through
`session/list` and may return only configuration options on resume.

[DSH SDK protocol]: https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/src/types.ts
[Pi RPC events]: https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md
[Codex app-server protocol]: https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md
[permission builder]: https://github.com/anomalyco/opencode/blob/7cea5575503538928298ed31b50f7adf288d3134/packages/cli/src/acp/permission.ts
[tool mapper]: https://github.com/anomalyco/opencode/blob/7cea5575503538928298ed31b50f7adf288d3134/packages/cli/src/acp/tool.ts
[upstream permission tests]: https://github.com/anomalyco/opencode/blob/7cea5575503538928298ed31b50f7adf288d3134/packages/cli/test/acp/permission.test.ts
[ACP service]: https://github.com/anomalyco/opencode/blob/7cea5575503538928298ed31b50f7adf288d3134/packages/cli/src/acp/service.ts
