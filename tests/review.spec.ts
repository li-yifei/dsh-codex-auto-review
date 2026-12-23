import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import * as AutoReview from '../src/index.ts'
import { CallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'

class ScriptedLlm {
  readonly requests: GenerateOptions[] = []

  constructor(
    private readonly text: string,
    private readonly finish: StreamChunk & { type: 'finish' } = { type: 'finish', reason: { kind: 'stop' } },
    private readonly catalog: Record<string, string[]> = {},
  ) {}

  listProviders(): Array<{ id: string; name: string }> {
    return Object.keys(this.catalog).map(id => ({ id, name: id }))
  }

  async listModels(provider: string): Promise<Array<{ id: string; name: string }>> {
    return (this.catalog[provider] ?? []).map(id => ({ id, name: id }))
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-end', index: 0, block: { type: 'text', text: this.text } }
    yield { type: 'usage', usage: { inputTokens: 321, outputTokens: 7 } }
    yield this.finish
  }
}

function provideMode(ctx: Context): { registrations: string[] } {
  const registrations: string[] = []
  ctx.provide('tools', {})
  ctx.provide('permissionPresets', {
    current: (events: Array<{ type: string; data: { preset?: string } }>) => events.findLast(event => event.type === 'permission/preset')?.data.preset ?? 'workspace-write',
    register: (name: string) => {
      registrations.push(name)
      return () => { registrations.splice(registrations.indexOf(name), 1) }
    },
  })
  return { registrations }
}

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  const events: Array<{ type: string; data: Record<string, unknown> }> = [{ type: 'permission/preset', data: { preset: 'auto-review' } }]
  const session = {
    events,
    append(type: string, data: Record<string, unknown>) { events.push({ type, data }); return events.at(-1) },
  }
  return {
    agent: { session } as unknown as Agent,
    toolName: 'bash',
    callId: CallId('call-1'),
    reason: 'run the project test suite',
    ...overrides,
  }
}

async function mounted(text: string, tools: string[] = ['bash']): Promise<{ ctx: Context; adapter: ScriptedLlm }> {
  const ctx = new Context()
  const adapter = new ScriptedLlm(text, undefined, { 'review-route': ['review-model'] })
  ctx.provide('llm', adapter)
  provideMode(ctx)
  AutoReview.apply(ctx, {
    enabled: true,
    provider: 'review-route',
    model: 'review-model',
    tools,
  })
  return { ctx, adapter }
}

async function decide(ctx: Context, req: ApprovalRequest, fallback: ApprovalOutcome = 'unavailable'): Promise<ApprovalOutcome> {
  if (req.callId !== undefined) {
    const decision = await ctx.waterfall('tools/pre-execute', {
      callId: req.callId,
      rootCallId: req.callId,
      name: req.toolName,
      arguments: { command: 'pnpm test' },
      agent: req.agent,
      signal: req.signal ?? new AbortController().signal,
      token: {},
    } as never, () => Promise.resolve({ kind: 'allow' as const }))
    if (decision.kind === 'ask') req = { ...req, ...decision.reason === undefined ? {} : { reason: decision.reason } }
  }
  return await ctx.waterfall('approval/request', req, () => Promise.resolve(fallback))
}

describe('codex auto review approval answerer', () => {
  it('maps a strict allow response to one one-shot grant using a tool-free request', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}')

    const req = request()
    await expect(decide(ctx, req)).resolves.toBe('allowed-once')
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]).toMatchObject({
      provider: 'review-route', model: 'review-model', maxTokens: 32, tools: [],
    })
    expect(req.agent.session.events.find(event => event.type === 'auto-review/decided')?.data).toMatchObject({
      provider: 'review-route',
      model: 'review-model',
      outcome: 'allowed',
      riskLevel: 'low',
      userAuthorization: 'unknown',
      reason: 'Auto-review returned a low-risk allow decision.',
      inputTokens: 321,
      outputTokens: 7,
    })
  })

  it('records the route that handled a decision even if it disappears mid-stream', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"deny"}')
    const stream = adapter.stream.bind(adapter)
    adapter.stream = async function * (options) {
      adapter.listProviders = () => []
      ctx.emit('llm/adapters-updated')
      yield * stream(options)
    }
    const req = request()
    await expect(decide(ctx, req)).resolves.toBe('rejected')
    expect(req.agent.session.events.find(event => event.type === 'auto-review/decided')?.data).toMatchObject({
      provider: 'review-route', model: 'review-model', outcome: 'rejected',
    })

    await expect(decide(ctx, request())).resolves.toBe('unavailable')
    expect(adapter.requests).toHaveLength(1)
  })

  it('reviews a planned action larger than the old 12000-character limit by default', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}')
    const req = request()
    const decision = await ctx.waterfall('tools/pre-execute', {
      callId: req.callId,
      rootCallId: req.callId,
      name: req.toolName,
      arguments: { file_path: '/tmp/large.txt', content: 'x'.repeat(20_000) },
      agent: req.agent,
      signal: new AbortController().signal,
      token: {},
    } as never, () => Promise.resolve({ kind: 'allow' as const }))
    expect(decision.kind).toBe('ask')
    if (decision.kind !== 'ask') throw new Error('expected Auto Review approval request')

    await expect(ctx.waterfall('approval/request', { ...req, reason: decision.reason }, () => Promise.resolve('rejected'))).resolves.toBe('allowed-once')
    expect(adapter.requests).toHaveLength(1)
  })

  it('explains when a planned action exceeds the configured character safety bound', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}')
    const req = request()
    let humanReason: string | undefined
    ctx.on('approval/request', (request, _next) => {
      humanReason = request.reason
      return Promise.resolve('rejected')
    })
    const decision = await ctx.waterfall('tools/pre-execute', {
      callId: req.callId,
      rootCallId: req.callId,
      name: req.toolName,
      arguments: { content: 'x'.repeat(70_000) },
      agent: req.agent,
      signal: new AbortController().signal,
      token: {},
    } as never, () => Promise.resolve({ kind: 'allow' as const }))
    expect(decision.kind).toBe('ask')
    if (decision.kind !== 'ask') throw new Error('expected human approval request')

    await ctx.waterfall('approval/request', { ...req, reason: decision.reason }, () => Promise.resolve('rejected'))
    expect(humanReason).toContain('exceeds maxInputChars (65536)')
    expect(adapter.requests).toHaveLength(0)
  })

  it('does not mutate the official static permission registry during discovery', async () => {
    const ctx = new Context()
    const adapter = new ScriptedLlm('{"outcome":"allow"}', undefined, {
      discovered: ['review-model'],
    })
    ctx.provide('llm', adapter)
    const { registrations } = provideMode(ctx)
    AutoReview.apply(ctx, { enabled: true, model: 'review-model', tools: ['bash'] })

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(registrations).toEqual([])
  })

  it('does not mutate the static permission registry when the route is unavailable', async () => {
    const ctx = new Context()
    const adapter = new ScriptedLlm('{"outcome":"allow"}', undefined, { unrelated: ['other-model'] })
    ctx.provide('llm', adapter)
    const { registrations } = provideMode(ctx)
    AutoReview.apply(ctx, { enabled: true, model: 'review-model', tools: ['bash'] })

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(registrations).toEqual([])
  })

  it('automatically selects the only provider that lists the configured model', async () => {
    const ctx = new Context()
    const adapter = new ScriptedLlm('{"outcome":"allow"}', undefined, {
      unrelated: ['other-model'],
      discovered: ['review-model'],
    })
    ctx.provide('llm', adapter)
    provideMode(ctx)
    expect(ctx.llm.listProviders()).toEqual([
      { id: 'unrelated', name: 'unrelated' },
      { id: 'discovered', name: 'discovered' },
    ])
    await expect(ctx.llm.listModels('discovered')).resolves.toEqual([
      { id: 'review-model', name: 'review-model' },
    ])
    AutoReview.apply(ctx, { enabled: true, model: 'review-model', tools: ['bash'] })

    const outcome = await decide(ctx, request())
    expect(adapter.requests).toHaveLength(1)
    expect(outcome).toBe('allowed-once')
    expect(adapter.requests[0]).toMatchObject({ provider: 'discovered', model: 'review-model' })
  })

  it('explains an unavailable reviewer route in the human approval request', async () => {
    const ctx = new Context()
    const adapter = new ScriptedLlm('{"outcome":"allow"}', undefined, { unrelated: ['other-model'] })
    ctx.provide('llm', adapter)
    provideMode(ctx)
    AutoReview.apply(ctx, { enabled: true, model: 'review-model', tools: ['bash'] })
    let humanReason: string | undefined
    ctx.on('approval/request', (request, _next) => {
      humanReason = request.reason
      return Promise.resolve('rejected')
    })

    await decide(ctx, request(), 'rejected')
    expect(humanReason).toContain('reviewer route unavailable')
  })

  it('fails closed when more than one provider lists the configured model', async () => {
    const ctx = new Context()
    const adapter = new ScriptedLlm('{"outcome":"allow"}', undefined, {
      first: ['review-model'],
      second: ['review-model'],
    })
    ctx.provide('llm', adapter)
    provideMode(ctx)
    AutoReview.apply(ctx, { enabled: true, model: 'review-model', tools: ['bash'] })

    await expect(decide(ctx, request(), 'rejected')).resolves.toBe('rejected')
    expect(adapter.requests).toHaveLength(0)
  })

  it('delegates outside the auto-review permission preset', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}')
    const req = request({ agent: { session: { events: [{ type: 'permission/preset', data: { preset: 'workspace-write' } }] } } as unknown as Agent })

    await expect(decide(ctx, req, 'rejected')).resolves.toBe('rejected')
    expect(adapter.requests).toHaveLength(0)
  })

  it('omits the potentially sensitive approval reason by default', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}')

    await decide(ctx, request({ reason: 'Authorization header contains test-only-secret-value' }))
    const content = adapter.requests[0]?.messages[0]?.content[0]
    expect(content).toMatchObject({ type: 'text' })
    expect(content && 'text' in content ? content.text : '').not.toContain('test-only-secret-value')
    expect(content && 'text' in content ? content.text : '').not.toContain('Authorization')
  })

  it('leaves tools outside the reviewer scope to the official execution policy', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}', ['bash'])
    const req = request({ toolName: 'todo_write' })

    await expect(decide(ctx, req, 'allowed-once')).resolves.toBe('allowed-once')
    expect(adapter.requests).toHaveLength(0)
    expect(req.reason).toBe('run the project test suite')
  })

  it('accepts a Guardian assessment JSON object wrapped in transient prose', async () => {
    const { ctx } = await mounted('preface {"risk_level":"medium","user_authorization":"low","outcome":"allow","rationale":"Narrow requested action."} suffix')
    const req = request()

    await expect(decide(ctx, req)).resolves.toBe('allowed-once')
    expect(req.agent.session.events.find(event => event.type === 'auto-review/decided')?.data).toMatchObject({
      riskLevel: 'medium', userAuthorization: 'low', reason: 'Narrow requested action.',
    })
  })

  it('fails closed when an optional Guardian assessment enum is invalid', async () => {
    const { ctx } = await mounted('{"risk_level":"safe","outcome":"allow"}')

    await expect(decide(ctx, request(), 'rejected')).resolves.toBe('rejected')
  })

  it('normalizes a bare deny using Codex Guardian defaults', async () => {
    const { ctx } = await mounted('{"outcome":"deny"}')
    const req = request()

    await expect(decide(ctx, req)).resolves.toBe('rejected')
    expect(req.agent.session.events.find(event => event.type === 'auto-review/decided')?.data).toMatchObject({
      outcome: 'rejected',
      riskLevel: 'high',
      userAuthorization: 'unknown',
      reason: 'Auto-review returned a deny decision without a rationale.',
    })
  })

  it.each([
    ['deny', '{"outcome":"deny"}', 'rejected'],
    ['ask-human', '{"decision":"ask-human"}', 'unavailable'],
    ['malformed output', 'allow', 'unavailable'],
    ['unknown decision', '{"decision":"allow-always"}', 'unavailable'],
  ] as const)('fails closed for %s', async (_label, response, expected) => {
    const { ctx } = await mounted(response)
    await expect(decide(ctx, request())).resolves.toBe(expected)
  })

  it('delegates requests without a call id instead of inventing an auditable identity', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}')

    const { callId: _callId, ...withoutCallId } = request()
    await expect(decide(ctx, withoutCallId, 'rejected')).resolves.toBe('rejected')
    expect(adapter.requests).toHaveLength(0)
  })

  it('returns cancelled without model I/O when the owner signal is already aborted', async () => {
    const { ctx, adapter } = await mounted('{"outcome":"allow"}')
    const controller = new AbortController()
    controller.abort()

    await expect(decide(ctx, request({ signal: controller.signal }))).resolves.toBe('cancelled')
    expect(adapter.requests).toHaveLength(0)
  })
})
