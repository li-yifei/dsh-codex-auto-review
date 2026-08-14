import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Loader } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Agent } from '@deepseek-ai/dsh-agent'
import * as reviewer from '../src/index.ts'
import LlmRuntime, { CallId, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'

let root: string | undefined
let context: Context | undefined

class LoaderAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'text-delta', index: 0, text: '{"outcome":"allow"}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function loadComposition(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-auto-review-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-llm'",
    "- name: '@li-yifei/dsh-codex-auto-review'",
    '  config:',
    '    enabled: true',
    "    provider: 'review-route'",
    "    model: 'review-model'",
    '    timeoutMs: 1000',
    '    maxInputChars: 1000',
    '    includeReason: false',
    '    tools:',
    "      - 'bash'",
    '',
  ].join('\n'))

  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  context.provide('tools', {})
  context.provide('permissionPresets', {
    current: (events: Array<{ type: string; data: { preset?: string } }>) => events.findLast(event => event.type === 'permission/preset')?.data.preset ?? 'workspace-write',
    register: () => () => {},
  })
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['@li-yifei/dsh-codex-auto-review', reviewer],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  return context
}

function request(toolName: string): ApprovalRequest {
  const events: Array<{ type: string; data: Record<string, unknown> }> = [{ type: 'permission/preset', data: { preset: 'auto-review' } }]
  return {
    agent: { session: { events, append(type: string, data: Record<string, unknown>) { events.push({ type, data }); return events.at(-1) } } } as unknown as Agent,
    toolName,
    callId: CallId(`call-${toolName}`),
    reason: 'private reason',
  }
}

async function decide(ctx: Context, req: ApprovalRequest, fallback: ApprovalOutcome): Promise<ApprovalOutcome> {
  if (req.callId !== undefined) {
    const pre = await ctx.waterfall('tools/pre-execute', {
      callId: req.callId,
      rootCallId: req.callId,
      name: req.toolName,
      arguments: { command: 'pnpm test' },
      agent: req.agent,
      signal: new AbortController().signal,
      token: {},
    } as never, () => Promise.resolve({ kind: 'allow' as const }))
    if (pre.kind === 'ask') req = { ...req, ...pre.reason === undefined ? {} : { reason: pre.reason } }
  }
  return await ctx.waterfall('approval/request', req, () => Promise.resolve(fallback))
}

describe('codex auto review Loader composition', () => {
  it('mounts from cordis.yml, reviews allowlisted tools, and delegates every other tool', async () => {
    const ctx = await loadComposition()
    const unloaded = [...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)
    expect(unloaded).toEqual([])
    expect('default' in reviewer).toBe(false)

    const adapter = new LoaderAdapter()
    ctx.llm.registerAdapter(['review-route'], adapter)
    await expect(decide(ctx, request('bash'), 'unavailable')).resolves.toBe('allowed-once')
    await expect(decide(ctx, request('write'), 'rejected')).resolves.toBe('rejected')
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]).toMatchObject({ provider: 'review-route', model: 'review-model', tools: [] })
  })
})
