# @li-yifei/dsh-codex-auto-review

Adds an `Auto Review` per-session permission mode backed by a tool-free Codex reviewer model. The mode combines the official `danger-full-access` sandbox with approval policy `ask`: configured tools go to the reviewer, other tools retain DSH's official policy, and the standard permission modes retain their normal behavior.

## Prerequisite: a Codex subscription bridge

This package does **not** provide a Codex subscription, account, API credential, or model endpoint. It is useful only when DSH already has a working provider route to a Codex reviewer model.

A typical setup uses a bridge such as [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), or another compatible service, to expose the user's Codex subscription through an OpenAI-compatible API that DSH can configure as a provider. This project is independent of CLIProxyAPI and does not install, configure, endorse, or support that service.

The configured reviewer model must either appear in exactly one registered DSH provider catalog, or `provider` must be set explicitly. If no usable route exists—or discovery is ambiguous—Auto Review fails closed and delegates reviewed operations to human approval.

## Compatibility

The package targets DeepSeek Harness `0.1.0-rc.6` and uses only APIs and bundle configuration published by the official packages. Its bundle patch adds `auto-review` to the existing `@deepseek-ai/dsh-permission-presets` configuration and inserts the reviewer plugin. It does not replace the permission service or add methods to DSH services.

## Configuration

The bundle configures this official permission preset:

```yaml
auto-review:
  sandbox: danger-full-access
  approval: ask
  name: Auto Review
```

Selecting it through `/permission auto-review` records the choice per session. The reviewer participates only while the last selected permission preset is `auto-review`.

`model` identifies the reviewer model. `provider` is optional: when omitted, the plugin scans registered provider catalogs and uses the route only when exactly one provider lists the model ID. An explicit provider must exist but may route a model omitted from its catalog.

`tools` defines which tool calls Auto Review proactively gates and reviews. The bundle initially covers `bash`, `write`, and `edit`; all other tools retain DSH's official execution and approval policy, matching Codex Guardian's placement after the tool policy has determined that approval is needed. `timeoutMs` defaults to 90 seconds, and `maxInputChars` bounds the planned action. Tool arguments and optional approval reasons may contain sensitive data, so use only a trusted reviewer route.

The reviewer emits one JSON object whose `outcome` is `allow` or `deny`, with optional `risk_level`, `user_authorization`, and `rationale`. Allow maps to `allowed-once`, deny maps to `rejected`, and uncertainty, malformed output, timeout, catalog ambiguity, or model failure delegates to the existing human answerer.

## Releases

Publishing is performed by `.github/workflows/publish.yml` when a GitHub Release is published. The workflow uses npm Trusted Publishing (GitHub OIDC), contains no npm token, verifies that the release tag is exactly `v<package version>`, and publishes prereleases to `next` or stable versions to `latest`.

The publish job is explicitly restricted to `li-yifei/dsh-codex-auto-review`. npm must also bind its Trusted Publisher to this exact repository, workflow filename (`publish.yml`), and GitHub environment (`npm`). Forks can copy the workflow but cannot obtain the original repository's npm publishing identity.

## Model Experience

The plugin makes one auxiliary request for each approval-gated allowlisted tool call in an Auto Review session. It adds no text to the main agent context and does not change that conversation's KV-cache prefix. Reviewer input is bounded by `maxInputChars`, reviewer output by 32 tokens, and reviewer tools are always empty. The durable `auto-review/decided` event is rendered in Web Trajectory.

## Known Limitations and Deferred Work

- Official DSH rc.6 permission options come from static composition. `Auto Review` therefore remains visible even when provider discovery finds zero or multiple matching routes. In that state, attempted reviewed operations delegate to human approval. Hiding the option dynamically is not possible through the published rc.6 permission API.
- Provider discovery depends on model catalogs. An unlisted pass-through model requires an explicit provider.
- Parsed tool arguments and optional approval reasons are sent without semantic redaction; keep the allowlist narrow and use a trusted route.
