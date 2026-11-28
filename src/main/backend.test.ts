import { randomUUID } from 'node:crypto'
import { EventType, type AGUIEvent } from '@ag-ui/core'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { TaskSnapshot, UiSurface } from '../shared/ipc'
import { Backend } from './backend'

const children: Backend[] = []
const folders: string[] = []
const venvPython = resolve('backend', '.venv', ...(process.platform === 'win32'
  ? ['Scripts', 'python.exe']
  : ['bin', 'python']))

function mockBackend(
  code: string, timeout = 2_000,
  approvePassword?: (origin: string, signal: AbortSignal) => Promise<string | null>,
) {
  const folder = mkdtempSync(join(tmpdir(), 'openassistant-rpc-'))
  folders.push(folder)
  const script = join(folder, 'mock.py')
  writeFileSync(script, code)
  const backend = new Backend(venvPython, script, folder, timeout, undefined, undefined, approvePassword)
  children.push(backend)
  return backend
}

afterEach(async () => {
  await Promise.all(children.splice(0).map((child) => child.stop()))
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('Python RPC supervisor', () => {
  it('invokes the local backend', async () => {
    const backend = new Backend(venvPython, resolve('backend/bootstrap.py'), tmpdir())
    children.push(backend)
    await expect(backend.helloWorld()).resolves.toEqual({ message: 'Hello, world! From Python.' })
  })

  it('requests a new decision for each password fill', async () => {
    const decisions: string[] = []
    const backend = mockBackend(`
import json
import sys
import uuid

request = json.loads(sys.stdin.readline())
for expected in (None, "fixture-password", None):
    token = str(uuid.uuid4())
    print(json.dumps({"jsonrpc": "2.0", "method": "vault.approval",
                      "params": {"token": token, "origin": "https://example.com"}}), flush=True)
    reply = json.loads(sys.stdin.readline())
    assert reply["id"] == token
    assert reply["method"] == "vault.result"
    assert reply["params"]["password"] == expected
print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": {"message": "Done"}}), flush=True)
`, 2_000, async (origin, signal) => {
      expect(signal.aborted).toBe(false)
      decisions.push(origin)
      return decisions.length === 2 ? 'fixture-password' : null
    })
    await expect(backend.helloWorld()).resolves.toEqual({ message: 'Done' })
    expect(decisions).toEqual(Array(3).fill('https://example.com'))
  })

  it('streams a checklist preview and restores saved edits after restart', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'openassistant-storage-'))
    folders.push(folder)
    const bootstrap = resolve('backend/bootstrap.py')
    const start = () => {
      const backend = new Backend(venvPython, bootstrap, folder, 5_000, undefined, folder)
      children.push(backend)
      return backend
    }

    const first = start()
    const conversation = 'restart-test'
    const message = 'checklist: Draft the announcement, Confirm the launch date'
    const previews: UiSurface[] = []
    const updates: (string | null)[] = []
    const reply = await first.sendChat(message, conversation, undefined, (surface) => {
      expect(updates).toEqual([null])
      previews.push(surface)
    }, text => updates.push(text))
    expect(updates.filter(text => text !== null)).toEqual([
      'Here’s your ', 'Here’s your editable che', 'Here’s your editable checklist.',
    ])
    expect(reply.surface).toBeDefined()
    expect(previews).toEqual([reply.surface])
    const surface = reply.surface!
    const event = {
      type: 'STATE_DELTA',
      delta: [{ op: 'replace', path: '/items/0/checked', value: true }],
    } as const
    const edit = {
      conversation,
      surfaceId: surface.id,
      event: { ...event, delta: [...event.delta] },
    }
    await expect(first.saveSurface({ ...edit, conversation: 'another-chat' })).rejects.toThrow('UI card not found')
    const saved = await first.saveSurface(edit)
    expect(saved.event.snapshot.items.map(item => item.checked)).toEqual([true, false])
    await first.stop()

    const restarted = start()
    await expect(restarted.chatHistory(conversation, 0)).resolves.toEqual({
      turns: [{ message, reply: reply.message, surface: saved }],
      next_offset: null,
    })
  }, 10_000)

  it('routes chat text to its pending turn before the final reply', async () => {
    const backend = mockBackend(`
import json
import sys
for line in sys.stdin:
    request_id = json.loads(line)["id"]
    for text in ["Checking", "Checking sources."]:
        print(json.dumps({"jsonrpc": "2.0", "method": "chat.text",
                          "params": {"id": request_id, "text": text}}), flush=True)
    print(json.dumps({"jsonrpc": "2.0", "id": request_id,
                      "result": {"message": "Done.", "intermediate": "Checking sources."}}), flush=True)
`)
    const snapshots: (string | null)[] = []
    await expect(backend.sendChat('Check sources', '', undefined, undefined, text => snapshots.push(text)))
      .resolves.toEqual({ message: 'Done.', intermediate: 'Checking sources.' })
    expect(snapshots).toEqual(['Checking', 'Checking sources.'])
  })

  it('streams and routes concurrent AG-UI runs, form actions and cancellation', async () => {
    const backend = new Backend(venvPython, resolve('backend/bootstrap.py'), tmpdir())
    children.push(backend)

    function start() {
      const target = { conversation: randomUUID(), runId: randomUUID() }
      const events: AGUIEvent[] = []
      let ready = () => {}
      const waiting = new Promise<void>(resolve => { ready = resolve })
      const result = backend.runChat('a2ui demo', target.conversation, { chatModel: '', taskModel: '' },
        target.runId, event => {
          events.push(event)
          if (event.type === EventType.STATE_SNAPSHOT && event.snapshot.phase === 'awaiting_input') ready()
        })
      const premature = result.then(() => { throw new Error('Run finished before opening its form') })
      return { target, events, waiting: Promise.race([waiting, premature]), result }
    }

    const first = start()
    const second = start()
    await Promise.all([first.waiting, second.waiting])
    const action = {
      surfaceId: first.target.runId, sourceComponentId: 'submit', name: 'submitAnswer',
      context: { answer: 'Proceed' },
    } as const
    await expect(backend.chatAction({ ...first.target, conversation: second.target.conversation, action }))
      .rejects.toThrow('Active run not found')
    await expect(backend.chatAction({ ...first.target, action: { ...action, surfaceId: second.target.runId } }))
      .rejects.toThrow('Invalid form submission')
    await expect(backend.chatAction({ ...first.target, action })).resolves.toBe(true)
    await expect(backend.chatAction({ ...first.target, action })).rejects.toThrow()
    await expect(backend.cancelChat(second.target)).resolves.toBe(true)
    await expect(first.result).resolves.toEqual({
      intermediate: 'I’ll open a short interactive form.',
      message: 'Thanks. Your answer was: Proceed',
    })
    await expect(second.result).resolves.toEqual({ message: 'Run cancelled.', cancelled: true })

    expect(first.events.map(event => event.type)).toEqual(expect.arrayContaining([
      EventType.RUN_STARTED, EventType.TEXT_MESSAGE_CONTENT, EventType.TOOL_CALL_START, EventType.CUSTOM,
      EventType.TOOL_CALL_RESULT, EventType.RUN_FINISHED,
    ]))
    expect(first.events[0]).toMatchObject({ runId: first.target.runId, threadId: first.target.conversation })
    expect(first.events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, runId: first.target.runId })
    expect(second.events.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED, runId: second.target.runId, outcome: { type: 'cancelled' },
    })
    await expect(backend.chatHistory(second.target.conversation, 0)).resolves.toEqual({ turns: [], next_offset: null })
    const followup = await backend.runChat('checklist: Publish', second.target.conversation,
      { chatModel: '', taskModel: '' }, randomUUID(), () => {})
    expect(followup.surface?.event.snapshot.items).toEqual([{ label: 'Publish', checked: false }])
  }, 12_000)

  it('closes an open text message when a run is cancelled mid-stream', async () => {
    const backend = new Backend(venvPython, resolve('backend/bootstrap.py'), tmpdir())
    children.push(backend)
    const target = { conversation: randomUUID(), runId: randomUUID() }
    const types: EventType[] = []
    let cancellation: Promise<boolean> | undefined
    await expect(backend.runChat('hello', target.conversation, { chatModel: '', taskModel: '' }, target.runId, event => {
      types.push(event.type)
      if (event.type === EventType.TEXT_MESSAGE_CONTENT) cancellation ??= backend.cancelChat(target)
    })).resolves.toMatchObject({ cancelled: true })
    await expect(cancellation).resolves.toBe(true)
    expect(types).toContain(EventType.TEXT_MESSAGE_CONTENT)
    expect(types.slice(-2)).toEqual([EventType.TEXT_MESSAGE_END, EventType.RUN_FINISHED])
  }, 10_000)

  it('reports run errors through AG-UI and leaves the transport usable', async () => {
    const backend = new Backend(venvPython, resolve('backend/bootstrap.py'), tmpdir())
    children.push(backend)
    const events: AGUIEvent[] = []
    await expect(backend.runChat('hello', randomUUID(), { chatModel: 'invalid:model', taskModel: '' },
      randomUUID(), event => events.push(event))).rejects.toThrow('Check the model ID')
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: '-32004' })
    await expect(backend.helloWorld()).resolves.toMatchObject({ message: expect.any(String) })
  }, 10_000)

  it('routes task notifications independently of RPC replies', async () => {
    const events: TaskSnapshot[] = []
    const folder = mkdtempSync(join(tmpdir(), 'openassistant-rpc-'))
    folders.push(folder)
    const script = join(folder, 'mock.py')
    writeFileSync(script, `
import json
import sys
for line in sys.stdin:
    request = json.loads(line)
    assert request["params"] == {
        "message": "task: Test", "conversation": "test-thread",
        "chat_model": "gateway/anthropic:claude-sonnet-4-6", "task_model": "ollama:qwen2.5:7b",
    }
    task = {"id": "task-1", "prompt": "Test", "progress": 0, "status": "queued", "result": None, "error": None}
    print(json.dumps({"jsonrpc": "2.0", "method": "tasks.updated", "params": task}))
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": {"message": task["id"]}}))
`)
    const backend = new Backend(venvPython, script, folder, 2_000, (task) => {
      if (task) events.push(task)
    })
    children.push(backend)

    await expect(backend.sendChat('task: Test', 'test-thread', {
      chatModel: 'gateway/anthropic:claude-sonnet-4-6',
      taskModel: 'ollama:qwen2.5:7b',
    })).resolves.toEqual({ message: 'task-1' })
    expect(events).toMatchObject([{ id: 'task-1', status: 'queued' }])
  })

  it('correlates out-of-order replies and reads split frames', async () => {
    const backend = mockBackend(`
import json
import sys
import time
requests = [json.loads(sys.stdin.readline()) for _ in range(2)]
for index in (1, 0):
    reply = json.dumps({"jsonrpc": "2.0", "id": requests[index]["id"], "result": {"message": str(index)}})
    sys.stdout.write(reply[:10])
    time.sleep(0.03)
    print(reply[10:])
`)
    await expect(Promise.all([backend.helloWorld(), backend.helloWorld()])).resolves.toEqual([
      { message: '0' }, { message: '1' },
    ])
  })

  it('rejects malformed responses', async () => {
    const backend = mockBackend("import sys\nsys.stdin.readline()\nprint('bad')\n")
    await expect(backend.helloWorld()).rejects.toThrow('Invalid backend response')
  })

  it('rejects calls if a child exits without responding', async () => {
    const backend = mockBackend('raise SystemExit(1)')
    await expect(backend.helloWorld()).rejects.toThrow('Backend process closed')
  })

  it('times out a child that fails to respond', async () => {
    const backend = mockBackend('import time\ntime.sleep(60)\n', 250)
    await expect(backend.helloWorld()).rejects.toThrow('timed out')
  })
})
