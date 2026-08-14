import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'
import { applyEntryPatches, entryListSchema } from '@deepseek-ai/cordis-plugin-include'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))

describe('codex auto review bundle', () => {
  it('replaces the base permission row with the package provider and inserts the reviewer', async () => {
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
      dsh?: { bundle?: { patch?: string } }
      exports?: Record<string, unknown>
      files?: string[]
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.exports).toHaveProperty('./permission-presets')
    expect(manifest.files).toContain('lib/permission-presets.js')

    const source = await readFile(`${packageRoot}/${manifest.dsh?.bundle?.patch}`, 'utf8')
    const patches = yaml.load(source, { schema: entryListSchema })
    expect(Array.isArray(patches)).toBe(true)
    const rows = applyEntryPatches([{
      id: 'permission',
      name: '@deepseek-ai/dsh-permission-presets',
      config: {},
    }], patches as never, () => {})

    expect(rows).toEqual([
      {
        id: 'permission',
        name: '@deepseek-ai/dsh-permission-presets',
        config: {},
        disabled: true,
      },
      {
        id: 'auto-review-permission',
        name: '@li-yifei/dsh-codex-auto-review/permission-presets',
        config: {
          presets: {
            'read-only': { sandbox: 'read-only', approval: 'ask' },
            'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
            'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
          },
        },
      },
      expect.objectContaining({ id: 'codex-auto-review', name: '@li-yifei/dsh-codex-auto-review' }),
    ])
  })
})
