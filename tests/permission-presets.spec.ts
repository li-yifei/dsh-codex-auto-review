import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import PermissionPresetService from '../src/permission-presets.ts'

async function harness(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('permission tests do not execute shell commands') },
    run() { throw new Error('permission tests do not execute shell commands') },
    start() { throw new Error('permission tests do not execute shell commands') },
  })
  await ctx.plugin(ApprovalService)
  await ctx.plugin(PermissionPresetService, {
    presets: {
      'read-only': { sandbox: 'read-only', approval: 'ask' },
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    },
  })
  return ctx
}

describe('standalone permission preset provider', () => {
  it('owns the configured rc.6 table and effect-scoped reviewer contribution', async () => {
    const ctx = await harness()
    const session = ctx.sessions.create(SessionId('standalone-permissions'))
    expect(ctx.permissionPresets.names).toEqual(['read-only', 'workspace-write', 'danger-full-access'])

    const dispose = ctx.permissionPresets.register('auto-review', {
      sandbox: 'danger-full-access', approval: 'ask', name: 'Auto Review',
    })
    expect(ctx.permissionPresets.names).toEqual(['read-only', 'workspace-write', 'danger-full-access', 'auto-review'])
    expect(ctx.sessionProjections.snapshot(session).values.permissions?.options.map(option => option.value)).toContain('auto-review')

    dispose()
    expect(ctx.permissionPresets.names).not.toContain('auto-review')
    expect(ctx.sessionProjections.snapshot(session).values.permissions?.options.map(option => option.value)).not.toContain('auto-review')
  })

  it('removes a contribution when its registering fiber is disposed', async () => {
    const ctx = await harness()
    const contributor = Object.assign((child: Context) => {
      child.permissionPresets.register('auto-review', { sandbox: 'danger-full-access', approval: 'ask' })
    }, { inject: ['permissionPresets'] })
    const fiber = await ctx.plugin(contributor)
    expect(ctx.permissionPresets.names).toContain('auto-review')
    await fiber.dispose()
    expect(ctx.permissionPresets.names).not.toContain('auto-review')
  })
})
