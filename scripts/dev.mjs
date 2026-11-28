import { spawn } from 'node:child_process'
import { createServer } from 'vite'
import electron from 'electron'
import { buildElectron } from './build.mjs'

await buildElectron()
const server = await createServer({ server: { host: '127.0.0.1' } })
try {
  await server.listen()
  const url = server.resolvedUrls.local[0]
  const env = { ...process.env, OPENASSISTANT_DEV_URL: url }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, ['.'], { stdio: 'inherit', env })
  const stop = () => child.kill()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGTERM' ? 0 : 1)))
    })
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
} finally {
  await server.close()
}
