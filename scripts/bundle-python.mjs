import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const backend = join(root, 'backend')
const output = join(root, '.runtime')
const version = readFileSync(join(backend, '.python-version'), 'utf8').trim()
const request = `cpython@${version}`
const platform = process.platform
const minor = version.split('.').slice(0, 2).join('.')

function includePythonRuntimeFile(source) {
  const rel = relative(prefix, source)
  if (!rel) return true
  const parts = rel.split(sep)
  const name = parts.at(-1)
  if (parts.includes('__pycache__') || /\.py[co]$/.test(name)) return false
  if (parts[0] === 'include') return false
  if (parts[0] === 'share' && ['doc', 'man', 'terminfo'].includes(parts[1])) return false
  if (parts[0] !== 'lib') return true
  if (/^(?:tcl|tk)\d/.test(parts[1])) return false
  if (parts[1] !== `python${minor}`) return true
  return !['ensurepip', 'idlelib', 'lib2to3', 'pydoc_data', 'site-packages', 'test', 'tkinter', 'turtledemo', 'venv'].includes(parts[2])
}

function stripPlaywrightNode(runtime) {
  if (platform !== 'linux') return
  const node = join(runtime, 'vendor', 'playwright', 'driver', 'node')
  const result = spawnSync('strip', ['--strip-unneeded', node], { stdio: 'inherit' })
  if (result.error?.code === 'ENOENT') {
    console.warn('strip is unavailable; keeping Playwright driver symbols')
    return
  }
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`strip failed (${result.signal ?? result.status})`)
  const smoke = spawnSync(node, ['--version'], { encoding: 'utf8' })
  if (smoke.error) throw smoke.error
  if (smoke.status !== 0) throw new Error('Stripped Playwright driver failed its startup check')
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: backend,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal ?? result.status})`)
  return result.stdout?.trim()
}

run('uv', ['python', 'install', '--no-bin', request], { stdio: 'inherit' })
const installed = run('uv', ['python', 'find', '--managed-python', '--no-project', request])
const prefix = run(installed, ['-I', '-c', 'import sys; print(sys.base_prefix)'])

mkdirSync(output, { recursive: true })
const staging = mkdtempSync(join(output, 'stage-'))
try {
  const runtime = join(staging, 'python-backend')
  // Packager copies extra resources through fs.cp, which can rewrite symlinks to absolute paths.
  // Materialize the runtime links and keep one copy of the POSIX interpreter.
  const aliases = new Set(platform === 'win32' ? [] : [
    join(prefix, 'bin', 'python'),
    join(prefix, 'bin', `python${minor}`),
  ])
  cpSync(prefix, join(runtime, 'python'), {
    recursive: true,
    dereference: true,
    filter: (source) => !aliases.has(source) && includePythonRuntimeFile(source),
  })
  cpSync(join(backend, 'bootstrap.py'), join(runtime, 'bootstrap.py'))
  cpSync(join(backend, 'local_backend'), join(runtime, 'local_backend'), {
    recursive: true,
    filter: (source) => !source.endsWith('__pycache__'),
  })

  const python = join(runtime, 'python', ...(platform === 'win32' ? ['python.exe'] : ['bin', 'python3']))
  const search = join(runtime, 'searxng')
  mkdirSync(search)
  for (const file of ['worker.py', 'settings.yml']) {
    cpSync(join(backend, 'searxng', file), join(search, file))
  }
  run(python, ['-I', '-B', join(root, 'scripts/fetch-searxng.py'), search, staging])
  run('uv', [
    'pip', 'sync', '--python', python, '--target', join(search, 'vendor'),
    '--require-hashes', '--no-build', join(backend, 'searxng', 'requirements.txt'),
  ], { env: { ...process.env, UV_LINK_MODE: 'copy' } })
  const searchScratch = join(staging, 'search-smoke')
  mkdirSync(searchScratch)
  const searchReady = run(python, ['-I', '-B', '-X', 'utf8', join(search, 'worker.py'), searchScratch], {
    cwd: staging,
    timeout: 15_000,
  })
  assert.deepEqual(JSON.parse(searchReady), { ready: true })

  const buildVenv = join(staging, 'venv')
  run('uv', ['sync', '--locked', '--no-dev', '--no-build', '--python', python], {
    env: { ...process.env, UV_PROJECT_ENVIRONMENT: buildVenv, UV_LINK_MODE: 'copy' },
  })
  const venvPython = join(buildVenv, ...(platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']))
  const sitePackages = run(venvPython, ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'])
  const scripts = run(venvPython, ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("scripts"))'])
  const monty = platform === 'win32' ? 'monty.exe' : 'monty'
  cpSync(join(scripts, monty), join(runtime, monty))
  cpSync(sitePackages, join(runtime, 'vendor'), {
    recursive: true,
    filter: (source) => !source.endsWith('__pycache__'),
  })
  stripPlaywrightNode(runtime)

  const frame = JSON.stringify({ jsonrpc: '2.0', id: 'bundle-smoke', method: 'hello_world' })
  const inputFile = join(staging, 'request.jsonl')
  writeFileSync(inputFile, frame + '\n')
  const input = openSync(inputFile, 'r')
  let reply
  try {
    reply = run(python, ['-I', '-B', '-u', join(runtime, 'bootstrap.py')], {
      stdio: [input, 'pipe', 'inherit'],
      cwd: staging,
      timeout: 30_000,
    })
  } finally {
    closeSync(input)
  }
  assert.deepEqual(JSON.parse(reply), {
    jsonrpc: '2.0', id: 'bundle-smoke', result: { message: 'Hello, world! From Python.' },
  })

  const destination = join(output, 'python-backend')
  rmSync(destination, { recursive: true, force: true })
  renameSync(runtime, destination)
  console.log(`Staged CPython ${version} for ${platform}/${process.arch} at ${destination}`)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
