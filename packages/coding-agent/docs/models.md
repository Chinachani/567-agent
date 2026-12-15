# 模型与凭证

## 路径

| 文件 | 用途 |
|------|------|
| `~/.567agent/agent/models.json` | 自定义/本地模型与 provider 覆盖 |
| `~/.567agent/agent/auth.json` | API key / OAuth token |

可用环境变量 `AGENT567_CODING_AGENT_DIR` 覆盖 agent 目录。

## `models.json` 最小例

```json
{
  "providers": {
    "ollama": {
      "baseUrl": "http://localhost:11434/v1",
      "api": "openai-completions",
      "apiKey": "ollama",
      "models": [{ "id": "llama3.1:8b" }]
    }
  }
}
```

常用 `api`：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai` 等（以 `@567agent/ai` 为准）。模型可写 `id`、`name`、`reasoning`、`input`、`contextWindow`、`maxTokens`、`cost` 等。

`maxTokens` 是可选的“最大输出 token 数”。Provider 或模型目录能提供可靠值时应保留该值；无法确认时请省略，不要填一个通用猜测值。567 Agent 会优先使用单次调用显式值，其次使用模型元数据；两者都缺失时，可选该字段的 Provider 会省略请求上限并交由模型服务决定。Anthropic Messages 因协议强制要求 `max_tokens`，未知模型会使用 4096 的保守输出预算并产生 warning。

可使用 `providers.<provider>.modelOverrides.<modelId>.api` 按型号覆盖协议，例如 `"openai-responses"`。注册表刷新后生效，已经在执行中的模型对象不变；移除该字段即恢复模型自身或服务商的协议。桌面“模型参数”的协议选择通过这一正式字段保存，而非修改全服务商默认。

加载逻辑：`src/models/configuration/`。

## 凭证

- 环境变量：如 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`（完整列表见 `@567agent/ai` / CLI help）。
- `auth.json`：登录/OAuth 与手动写入的 key。
- 解析顺序：显式配置 → env → auth 文件（实现见 `src/auth/`）。

## 扩展注册 Provider

`ExtensionAPI.registerProvider` 可覆盖 `baseUrl`、注册新 provider / OAuth / 自定义 stream。示例：`examples/extensions/custom-provider-*/`。

## CLI

```bash
vetta --list-models
vetta --model provider/id:high -p "hello"
```
