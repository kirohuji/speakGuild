import * as esbuild from 'esbuild'
import { mkdirSync } from 'node:fs'

mkdirSync('electron/dist', { recursive: true })

await esbuild.build({
  entryPoints: ['electron/src/plugin.ts'],
  outfile: 'electron/dist/plugin.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  external: ['electron'],
  logLevel: 'info',
})
