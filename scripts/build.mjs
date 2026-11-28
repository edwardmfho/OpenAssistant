import { isBuiltin } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'

export async function buildElectron() {
  for (const entry of ['main', 'preload']) {
    await build({
      configFile: false,
      resolve: { conditions: ['node', 'module', 'production'], mainFields: ['module'] },
      build: {
        target: 'node22',
        outDir: 'dist/electron',
        emptyOutDir: entry === 'main',
        lib: {
          entry: resolve('src', entry, 'index.ts'),
          formats: ['cjs'],
          fileName: () => `${entry}.cjs`,
        },
        rolldownOptions: {
          external: id => id === 'electron' || isBuiltin(id),
          output: { codeSplitting: false },
        },
      },
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildElectron()
  await build()
}
