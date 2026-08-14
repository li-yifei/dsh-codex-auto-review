import { defineConfig } from 'tsdown'

const external = [/^@deepseek-ai\//, 'zod']

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      invariant: 'src/invariant.ts',
      'permission-presets': 'src/permission-presets.ts',
    },
    outDir: 'lib',
    format: 'esm',
    fixedExtension: false,
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: false,
    deps: { neverBundle: external },
  },
  {
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: 'cjs',
    fixedExtension: false,
    platform: 'browser',
    target: 'es2024',
    dts: false,
    clean: false,
    deps: { neverBundle: external },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: 'window.__ModuleLoader__.load({ id: "@li-yifei/dsh-codex-auto-review", factory: (require) => {',
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
