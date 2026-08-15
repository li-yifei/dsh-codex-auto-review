/** Browser contribution that renders durable Auto Review decisions in Trajectory. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-runtime/client'
import type {} from '@deepseek-ai/dsh-client-ui-trajectory/client'

interface AutoReviewNode {
  kind: 'context'
  seq: number
  time: number
  content: Array<{ type: 'text'; text: string }>
  source: { kind: 'plugin'; plugin: 'codex-auto-review' }
  provenance: { role: 'plugin'; name: 'codex-auto-review' }
  form: null
}

const definition: ConversationNodeDefinition<AutoReviewNode> = {
  kind: 'trajectory-auto-review',
  target: 'trajectory',
  match: event => event.type === 'auto-review/decided'
    ? { id: String(event.seq), role: 'start' }
    : null,
  start: (_context, match) => {
    if (match.event.type !== 'auto-review/decided') throw new Error('trajectory-auto-review requires auto-review/decided')
    const data = match.event.data
    const label = data.outcome === 'allowed' ? 'Allowed' : data.outcome === 'rejected' ? 'Rejected' : 'Delegated to human'
    const assessment = data.riskLevel === undefined && data.userAuthorization === undefined
      ? ''
      : ` · Risk: ${data.riskLevel ?? 'unknown'} · Authorization: ${data.userAuthorization ?? 'unknown'}`
    return {
      kind: 'context',
      seq: match.event.seq,
      time: match.event.time,
      content: [{
        type: 'text',
        text: `Auto Review: ${label} by ${data.provider}/${data.model}${assessment}${data.reason === undefined ? '' : ` — ${data.reason}`}`,
      }],
      source: { kind: 'plugin', plugin: 'codex-auto-review' },
      provenance: { role: 'plugin', name: 'codex-auto-review' },
      form: null,
    }
  },
  update: context => context.state,
  buildViewNode: context => context.state === undefined ? null : {
    key: context.key,
    kind: context.kind,
    id: context.id,
    target: 'trajectory',
    anchorSeq: context.state.seq,
    location: context.start?.location ?? { kind: 'unresolved' },
    data: { kind: 'node', node: context.state },
  },
}

/** Register the Auto Review Trajectory contribution. @param ctx - browser plugin context. */
export function apply(ctx: Context): void {
  ctx.conversationEvents.register(definition)
}

/** Required browser services. */
export const inject = ['conversationEvents']
