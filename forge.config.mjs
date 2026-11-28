import { join, resolve } from 'node:path'
import { existsSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MakerDeb } from '@electron-forge/maker-deb'
import { MakerZIP } from '@electron-forge/maker-zip'
import { FusesPlugin } from '@electron-forge/plugin-fuses'
import { FuseV1Options, FuseVersion } from '@electron/fuses'

const root = fileURLToPath(new URL('.', import.meta.url))
const runtime = join(root, '.runtime', 'python-backend')
const iconExtension = process.platform === 'darwin' ? 'icns' : process.platform === 'win32' ? 'ico' : 'png'

function assertCleanRuntime(directory) {
  if (!existsSync(directory)) throw new Error('Bundled Python runtime is missing.')
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = entry.name.toLowerCase()
    if (/^(?:openassistant\.sqlite3|credential-vault\.sqlite3|chatgpt-credentials\.json|google-workspace(?:-oauth)?\.json)$/.test(name) ||
        /\.(?:sqlite3?|db)(?:-(?:wal|shm))?$/.test(name) || /^\.env(?:\.|$)/.test(name)) {
      throw new Error(`Refusing to package private data file: ${entry.name}`)
    }
    if (entry.isDirectory()) assertCleanRuntime(join(directory, entry.name))
  }
}

export default {
  packagerConfig: {
    asar: true,
    prune: false,
    icon: join(root, 'assets', `octopus-icon.${iconExtension}`),
    extraResource: [runtime, join(root, 'assets', 'octopus-icon.png')],
    ignore: (file) => !/^(?:[\\/]dist(?:[\\/]|$)|[\\/]package\.json$|$)/.test(file),
    ...(process.platform === 'darwin' && process.env.OPENASSISTANT_MAC_SIGN === '1'
      ? { osxSign: {} }
      : {}),
  },
  makers: [
    new MakerZIP({}, ['darwin', 'win32']),
    new MakerDeb({
      options: {
        categories: ['Utility'],
        description: 'A local-first desktop assistant',
        genericName: 'AI Assistant',
        icon: join(root, 'assets', 'octopus-icon.png'),
        bin: 'OpenAssistant',
        productName: 'OpenAssistant',
      },
    }, ['linux']),
  ],
  plugins: [
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    }),
  ],
  hooks: {
    prePackage: async (_config, platform, arch) => {
      if (platform !== process.platform || arch !== process.arch) {
        throw new Error('Package on a native runner matching the target OS and CPU.')
      }
      for (const script of ['scripts/build.mjs', 'scripts/bundle-python.mjs']) {
        const run = spawnSync(process.execPath, [script], { cwd: root, stdio: 'inherit' })
        if (run.error) throw run.error
        if (run.status !== 0) throw new Error(`${script} failed`)
      }
      assertCleanRuntime(runtime)
    },
  },
}
