# DSH Codex Auto Review

[![npm](https://img.shields.io/npm/v/%40li-yifei%2Fdsh-codex-auto-review/next?label=npm%40next)](https://www.npmjs.com/package/@li-yifei/dsh-codex-auto-review)
[![Publish](https://github.com/li-yifei/dsh-codex-auto-review/actions/workflows/publish.yml/badge.svg)](https://github.com/li-yifei/dsh-codex-auto-review/actions/workflows/publish.yml)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-0.1.0--rc.6-blue)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

一个专为 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness)开发的权限模式插件。它在每个会话的权限菜单中加入 **Auto Review（自动审核）**：执行 `bash`、`write`、`edit` 等操作前，先由独立且无工具权限的 Codex/GPT 模型判断允许或拒绝；审核不可用时安全回退到人工审批。

这个插件本身也是在 **DeepSeek Harness 中搭配 GPT 编程模型完成设计、编码、测试与发布的**。开发过程直接使用了 DSH 的会话、工具调用、权限系统、Trajectory 和插件组合能力，并用插件自己的 Auto Review 模式走过真实发布流程——一次“用 DSH + GPT 开发 DSH 插件”的自举实践。

## 为什么需要它

DSH 的 Full access 模式很方便，但使用的是 `danger-full-access + approval: never`。如果希望 Agent 拥有完整文件访问能力，又不想让高权限操作完全跳过审核，就需要一个介于“每次人工确认”和“全部自动放行”之间的审核层。

```text
DSH 工具策略 → 操作需要审核 → Codex/GPT reviewer → 单次允许 / 拒绝
                                      └─ 不可用 → DSH 人工审批
```

Auto Review 使用 DSH 官方权限组合：

```yaml
sandbox: danger-full-access
approval: ask
```

- 审核允许只授予本次执行（`allowed-once`）；
- 审核拒绝则阻止操作；
- 超时、格式错误、provider 歧义、catalog 查询失败或 model route 不可用都会失败关闭并转人工；
- 审核结果持久记录在 session 中，并在 Web **Trajectory** 显示 provider/model provenance；
- 未配置为审核范围的工具继续使用 DSH 官方执行与审批策略，启用 Auto Review 不会让 `todo_write` 之类的低风险会话工具误触发审批。

它不是“自动放行”，而是在 Full access 与人工逐次确认之间增加一个模型审核层。任何审核异常都会转人工，而不是绕过权限。

## 使用前提

本插件**不提供 Codex/GPT 订阅、账号、凭据或模型接口**。DSH 必须已经拥有一条可用的 reviewer model route。

一个典型方案是使用 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) 或其他兼容桥接服务，将自己的 Codex 订阅暴露成 OpenAI-compatible API，再配置为 DSH provider。本项目与 CLIProxyAPI 相互独立，不负责安装、配置、背书或支持该服务。

Reviewer model 必须满足以下条件之一：

1. 在且仅在一个已注册的 DSH provider catalog 中可发现；
2. 显式配置 `provider`。

如果不存在唯一可用 route，待审核操作会显示具体原因，并回退到人工审批。

## 安装

前置条件：

- DeepSeek Harness `0.1.0-rc.6`；
- 已配置 Codex/GPT-compatible DSH provider route；
- 默认 reviewer model ID 为 `codex-auto-review`。

将 prerelease 安装到实际启动 DSH 所使用的 profile（常见 Web profile 为 `web`）：

```bash
dsh plugin --profile web add @li-yifei/dsh-codex-auto-review@next
```

重启对应的 DSH 进程，然后在新会话或现有会话的权限菜单中选择 **Auto Review**。该选择按 session 记录，不会改变 Read Only、Workspace Write 或 Full access 的行为。

## 配置

随包提供的 DSH composition 会在官方 `@deepseek-ai/dsh-permission-presets` 配置中加入 Auto Review preset，并插入 reviewer 插件：

```yaml
- id: codex-auto-review
  name: '@li-yifei/dsh-codex-auto-review'
  config:
    enabled: true
    provider: ''
    model: codex-auto-review
    timeoutMs: 90000
    maxInputChars: 65536
    tools:
      - bash
      - write
      - edit
```

| 配置项 | 含义 |
| --- | --- |
| `provider` | 可选的 DSH provider ID；留空时只接受唯一 catalog route。 |
| `model` | Reviewer model ID；bundle 默认值为 `codex-auto-review`。 |
| `tools` | Auto Review 主动 gate 和审核的工具；其他工具保留 DSH 官方策略。 |
| `timeoutMs` | Reviewer 超时时间，默认 90 秒。 |
| `maxInputChars` | 完整 planned action 的字符安全上限，默认 `65536`。官方 rc.6 没有请求前 tokenizer API；超限时明确转人工。 |

Reviewer 只接收有硬上限的 planned action，不拥有任何工具，并遵循 Codex Guardian assessment 格式：`outcome` 必填，`risk_level`、`user_authorization` 与 `rationale` 可选。合法的 bare allow/deny 会按 Codex 规则补全默认风险、授权和理由，因此每条 Trajectory 都有一致的 assessment 描述；非法枚举或非 JSON 输出失败关闭并转人工。插件不会向主 Agent 对话加入文本，因此不会破坏主对话的 KV-cache prefix。

## 与 Codex Guardian 的审批边界对齐

本插件不是给所有 DSH 工具强行套一层白名单，而是遵循 Codex Guardian 的审批位置：

```text
Skip          → reviewer 不参与
NeedsApproval → Auto Review 可以审核
Forbidden     → 工具策略更早拒绝
```

在 DSH 中，`tools` 定义插件能够主动 gate 的操作；其他工具调用下一层官方策略。因此 `todo_write` 等低风险会话工具不会被错误地转成人工审批。

## 安全说明

- Auto Review 授予的是 `danger-full-access`，只应使用可信 reviewer route；
- 工具参数可能包含敏感值，发送给 reviewer 前不会进行语义级脱敏；插件不会重复附加包含同一 planned action 的内部 approval reason；
- Reviewer 输入受 `maxInputChars` 限制，输出受限且 tools 始终为空；超限时会显示具体上限并转人工；
- Provider 在响应中返回的真实 `inputTokens` 和 `outputTokens` 会写入 durable `auto-review/decided` 审计事件；官方 rc.6 没有请求前 `countTokens` API，因此字符上限只作为发送前的保守安全界限；
- Discovery 歧义和所有 reviewer 异常都会失败关闭并转人工；
- 官方 DSH rc.6 的 permission option 来自静态 composition，因此没有 reviewer route 时菜单中仍会显示 Auto Review；首次待审核操作会解释问题并转人工；
- 本包只使用官方 DSH rc.6 支持的 API 与 composition，不替换 permission service，也不依赖私有或 fork-only API。

## 发布

GitHub Release 通过[仓库限定的 Trusted Publishing workflow](.github/workflows/publish.yml)自动发布到 npm：不保存 npm token，tag 必须与 `package.json` 一致，测试和构建必须通过，并由 npm 记录 SLSA provenance。Prerelease 使用 `next`，稳定版使用 `latest`。

发布 job 和 npm OIDC identity 绑定到 `li-yifei/dsh-codex-auto-review`、`publish.yml` 与 `npm` environment。Fork 可以复制源码，但无法借用原仓库身份发布这个 npm package。

## License

[MIT](LICENSE)

---

# English

**DSH Codex Auto Review** is a permission-mode plugin built specifically for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). It adds a per-session **Auto Review** option: configured tool operations are reviewed by a separate, tool-free Codex/GPT model before DSH executes them, while reviewer failures safely fall back to human approval.

The plugin itself was designed, implemented, tested, and released **inside DeepSeek Harness with a GPT coding model**. It dogfoods DSH sessions, tools, permission composition, Trajectory, and its own Auto Review path—an example of building a DSH plugin with DSH + GPT.

## Why

Auto Review combines the official `danger-full-access` sandbox with `approval: ask`:

```text
DSH tool policy → operation needs review → Codex/GPT reviewer → allow once / reject
                                            └─ unavailable → human approval
```

It proactively gates configured tools (`bash`, `write`, and `edit` by default). Other tools retain DSH's official policy. Allow grants one execution only; deny rejects the operation. Timeout, malformed output, provider ambiguity, catalog failure, and unavailable routes all fail closed to DSH's human approval UI. Durable decisions are rendered in Web Trajectory with provider/model provenance.

## Prerequisite

This package does **not** provide a Codex/GPT subscription, account, credential, or endpoint. DSH must already have a usable reviewer model route.

A typical setup uses [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), or another compatible bridge, to expose the user's own Codex subscription through an OpenAI-compatible API and configure it as a DSH provider. This project is independent of CLIProxyAPI.

## Install

```bash
dsh plugin --profile web add @li-yifei/dsh-codex-auto-review@next
```

Restart that DSH process and select **Auto Review** from the session permission menu. See the Chinese sections above for the full configuration and security notes.

## License

[MIT](LICENSE)
