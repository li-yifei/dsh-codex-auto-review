# @li-yifei/dsh-codex-auto-review

Adds an `Auto Review` session permission mode backed by a tool-free reviewer model. The mode combines the `danger-full-access` sandbox with approval policy `ask`: configured tools go to the reviewer, other tools require human approval, and the standard read-only, workspace-write, and danger-full-access modes retain their normal behavior.

## Compatibility

The package targets DeepSeek Harness `0.1.0-rc.6` and carries its own permission-preset service provider. Its bundle patch replaces the base row `permission` with `@li-yifei/dsh-codex-auto-review/permission-presets`, configures read-only, workspace-write, and danger-full-access, then inserts the reviewer row. It does not import or require the installed `@deepseek-ai/dsh-permission-presets` package.

The provider mirrors the current permission-preset behavior, including effect-scoped `register(name, spec)` contributions. It uses only rc.6 public services and events.

## Configuration

When the reviewer route resolves, the reviewer contributes this option:

```yaml
auto-review:
  sandbox: danger-full-access
  approval: ask
  name: Auto Review
```

Selecting it through `/permission auto-review` records the choice per session. The reviewer participates only while that session's effective preset is `auto-review`. Provider removal unregisters the option without rewriting historical permission state.

`model` identifies the reviewer model. `provider` is optional: when omitted, the plugin scans registered provider catalogs and uses the route only when exactly one provider lists the model ID. Zero or multiple matches delegate to human approval. An explicit provider must exist but may route a model omitted from its catalog.

`tools` is an explicit model-review allowlist. The bundle initially reviews `bash`, `write`, and `edit`; other tools require human approval while Auto Review is selected. `timeoutMs` defaults to 90 seconds, and `maxInputChars` bounds the planned action. With `includeReason: true`, the request also includes the generated approval reason. Tool arguments and reasons may contain sensitive data, so use only a trusted reviewer route.

The reviewer emits one JSON object whose `outcome` is `allow` or `deny`, with optional `risk_level`, `user_authorization`, and `rationale`. Allow maps to `allowed-once`, deny maps to `rejected`, and uncertainty, malformed output, timeout, catalog ambiguity, or model failure delegates to the existing human answerer.

## Model Experience

The plugin makes one auxiliary request for each approval-gated allowlisted tool call in an Auto Review session. It adds no text to the main agent context and does not change that conversation's KV-cache prefix. Reviewer input is bounded by `maxInputChars`, reviewer output by 32 tokens, and reviewer tools are always empty. The durable `auto-review/decided` event is rendered in Web Trajectory.

## Known Limitations and Deferred Work

- DeepSeek Harness rc.6 session projections have no public topology-refresh method. Dynamic registration immediately affects direct projection reads and future event-driven frames, but an already open Web permission menu may keep its previous option list until the next session projection event or reconnect.
- Provider discovery depends on model catalogs. An unlisted pass-through model requires an explicit provider.
- Parsed tool arguments and optional approval reasons are sent without semantic redaction; keep the allowlist narrow and use a trusted route.
- This package is kept independently extractable and must be released from its standalone repository, not from a DeepSeek Harness fork checkout.
