import type { AGUIEvent, RunAgentInput } from '@ag-ui/core'
import { EventSchema } from '@ag-ui/core/schemas'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { TextDecoder } from 'node:util'
import { isFeedSnapshot, isDocumentPage, isGoogleStatus, isChatGPTStatus, isChatHistoryPage, isChatResponse, isChatText, isGreeting, isRecord, isUuid, isTask, isTaskPage, isSurface, type ChatExtensions, type MoveChatRequest, type ModelSettings, type RunAction, type RunTarget, type SurfaceEdit, type UiSurface, type TaskSnapshot } from '../shared/ipc'
import { log } from './log'

const MAX_FRAME = 1_048_576
const MAX_PENDING = 16
const decoder = new TextDecoder('utf-8', { fatal: true })

interface Pending {
  accept: (result: unknown) => boolean
  reject: (error: Error) => void
  timer: NodeJS.Timeout
  preview?: (surface: UiSurface) => void
  streamText?: (text: string | null) => void
  event?: (event: AGUIEvent) => void
}

export class Backend {
  private child?: ChildProcessWithoutNullStreams
  private readonly pending = new Map<string, Pending>()
  private readonly approvals = new Map<string, AbortController>()
  private retiring = false
  private stopping = false

  constructor(
    private readonly executable: string,
    private readonly script: string,
    private readonly cwd: string,
    private readonly timeoutMs = 5_000,
    private readonly onTaskUpdate?: (task: TaskSnapshot | null) => void,
    private readonly dataDirectory?: string,
    private readonly approvePassword?: (origin: string, signal: AbortSignal) => Promise<string | null>,
  ) {}

  start() {
    if (this.child || this.stopping) return
    const env = { ...process.env, OPENASSISTANT_DATA_DIR: this.dataDirectory }
    for (const key of Object.keys(env)) {
      if (/^(DEBUG|DEBUG_FILE|PWDEBUG|NODE_DEBUG|NODE_DEBUG_NATIVE|NODE_OPTIONS)$/i.test(key)) delete env[key as keyof typeof env]
    }
    const child = spawn(this.executable, ['-I', '-B', '-u', this.script], {
      cwd: this.cwd,
      stdio: 'pipe',
      env,
      windowsHide: true,
    })
    this.child = child
    this.retiring = false
    let partial: Buffer<ArrayBufferLike> = Buffer.alloc(0)

    child.stdout.on('data', (chunk: Buffer) => {
      if (this.retiring) return
      const bytes = Buffer.concat([partial, chunk])
      let offset = 0
      for (let end = bytes.indexOf(10, offset); end !== -1; end = bytes.indexOf(10, offset)) {
        if (end - offset >= MAX_FRAME || !this.receive(bytes.subarray(offset, end), child)) {
          this.retire(child, new Error('Invalid backend response'))
          return
        }
        offset = end + 1
      }
      partial = bytes.subarray(offset)
      if (partial.length >= MAX_FRAME) this.retire(child, new Error('Backend frame too large'))
    })
    child.stderr.setEncoding('utf8').on('data', (output: string) => {
      log('info', 'python_stderr', { output: output.trim().slice(0, 8192) })
    })
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.on('error', (error) => this.retire(child, error))
    }
    child.on('error', (error) => this.retire(child, error))
    child.once('close', (code, signal) => {
      this.cancelApprovals()
      this.child = undefined
      this.rejectAll(new Error('Backend process closed'))
      this.onTaskUpdate?.(null)
      log(this.stopping ? 'info' : 'warn', 'python_closed', { code, signal })
    })
    child.once('spawn', () => log('info', 'python_spawned', { pid: child.pid }))
  }

  googleStatus(action: 'status' | 'cancel' | 'disconnect') {
    return this.request(`google.${action}`, {}, isGoogleStatus)
  }

  googleStart(clientFile: string) {
    return this.request('google.start', { client_file: clientFile }, (value): value is string => {
      if (typeof value !== 'string') return false
      const url = URL.parse(value)
      return url?.origin === 'https://accounts.google.com' && !url.username && !url.password &&
        url.pathname === '/o/oauth2/v2/auth' && Boolean(url.search)
    })
  }

  chatGPTStatus(action: 'status' | 'cancel' | 'disconnect') {
    return this.request(`chatgpt.${action}`, {}, isChatGPTStatus)
  }

  chatGPTStart() {
    return this.request('chatgpt.start', {}, (url): url is string =>
      typeof url === 'string' && url.startsWith('https://auth.openai.com/api/accounts/authorize?'))
  }

  helloWorld() {
    return this.request('hello_world', {}, isGreeting)
  }

  sendChat(
    message: string, conversation = '', models?: ModelSettings,
    preview?: (surface: UiSurface) => void, streamText?: (text: string | null) => void,
  ) {
    const chatModel = models?.chatModel || null
    return this.request('chat.send', {
      message, conversation, chat_model: chatModel, task_model: models?.taskModel || chatModel,
    }, isChatResponse, 50_000, preview, streamText)
  }

  runChat(
    message: string, conversation: string, models: ModelSettings, runId: string,
    event: (event: AGUIEvent) => void, extensions?: ChatExtensions,
  ) {
    const chatModel = models.chatModel || null
    const input: RunAgentInput = {
      threadId: conversation, runId, protocolVersion: '1.0', state: {},
      messages: [{ id: runId, role: 'user', content: message }], tools: [], context: [], forwardedProps: {},
    }
    return this.request('chat.run', {
      chat_model: chatModel, task_model: models.taskModel || chatModel, input,
      extensions: extensions && {
        mcp_servers: extensions.mcpServers.map(({ name, url }) => ({ name, url })),
        skill_libraries: extensions.skillLibraries,
      },
    }, isChatResponse, 190_000, undefined, undefined, event)
  }

  cancelChat({ conversation, runId }: RunTarget) {
    return this.request('chat.cancel', { conversation, run_id: runId }, (value): value is true => value === true)
  }

  chatAction({ conversation, runId, action }: RunAction) {
    return this.request('chat.action', {
      conversation, run_id: runId,
      action: {
        surfaceId: action.surfaceId, sourceComponentId: action.sourceComponentId, name: action.name,
        context: { answer: action.context.answer },
      },
    }, (value): value is true => value === true)
  }

  saveSurface({ conversation, surfaceId, event }: SurfaceEdit) {
    return this.request('surfaces.update', { conversation, surface_id: surfaceId, event }, isSurface)
  }

  moveChat(request: MoveChatRequest) {
    return this.request('chat.move', request, (value): value is boolean => typeof value === 'boolean')
  }

  refreshFeed(workspace: string, conversation: string | null, model: string) {
    return this.request('feed.refresh', { workspace, conversation, model: model || null }, isFeedSnapshot, 105_000)
  }

  chatHistory(conversation: string, offset: number) {
    return this.request('chat.history', { conversation, offset }, isChatHistoryPage)
  }

  savePersona(persona: string) {
    return this.request('memory.save_persona', { persona }, (value): value is true => value === true)
  }

  generatedFile(conversation: string, fileId: string) {
    return this.request('documents.generated', { conversation, file_id: fileId }, isGreeting)
  }

  listDocuments(conversation: string, offset: number) {
    return this.request('documents.list', { conversation, offset }, isDocumentPage)
  }

  addDocument(conversation: string, path: string) {
    return this.request('documents.add', { conversation, path }, isGreeting)
  }

  listTasks(offset: number) {
    return this.request('tasks.list', { offset }, isTaskPage)
  }

  getTask(taskId: string) {
    return this.request('tasks.get', { task_id: taskId }, isTask)
  }

  cancelTask(taskId: string) {
    return this.request('tasks.cancel', { task_id: taskId }, isTask)
  }

  private async request<T>(
    method: string,
    params: object,
    validate: (result: unknown) => result is T,
    timeout = this.timeoutMs,
    preview?: (surface: UiSurface) => void,
    streamText?: (text: string | null) => void,
    event?: (event: AGUIEvent) => void,
  ): Promise<T> {
    this.start()
    const child = this.child
    if (!child || this.retiring || this.stopping || this.pending.size >= MAX_PENDING + (method === 'chat.cancel' || method === 'chat.action' ? 2 : 0)) {
      throw new Error('Backend unavailable or busy')
    }

    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.retire(child, new Error('Backend request timed out')), timeout)
      this.pending.set(id, {
        accept(result) {
          if (!validate(result)) return false
          resolve(result)
          return true
        },
        reject,
        timer,
        preview,
        streamText,
        event,
      })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.cancelApprovals()
    const child = this.child
    this.rejectAll(new Error('Backend is shutting down'))
    if (!child) return

    await new Promise<void>((resolve) => {
      const terminate = setTimeout(() => child.kill(), 1_000)
      const force = setTimeout(() => child.kill('SIGKILL'), 2_000)
      const done = () => {
        clearTimeout(terminate)
        clearTimeout(force)
        clearTimeout(finish)
        child.off('close', done)
        resolve()
      }
      const finish = setTimeout(done, 3_000)
      child.once('close', done)
      child.stdin.end()
    })
  }

  private cancelApprovals() {
    for (const approval of this.approvals.values()) approval.abort()
    this.approvals.clear()
  }

  private async passwordRequest(child: ChildProcessWithoutNullStreams, id: string, origin: string) {
    const controller = new AbortController()
    const canPrompt = this.approvals.size === 0 && !this.stopping && !this.retiring
    let password: string | null = null
    if (canPrompt) {
      this.approvals.set(id, controller)
      const timer = setTimeout(() => controller.abort(), 30_000)
      try {
        password = await this.approvePassword?.(origin, controller.signal) ?? null
      } catch {
        // Vault or dialog failures deny access without logging sensitive data.
      } finally {
        clearTimeout(timer)
        this.approvals.delete(id)
      }
    }
    if (this.child === child && !this.stopping && !this.retiring) {
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id, method: 'vault.result',
        params: { password: controller.signal.aborted ? null : password },
      }) + '\n')
    }
  }

  private receive(frame: Buffer, child: ChildProcessWithoutNullStreams): boolean {
    let response: unknown
    try {
      response = JSON.parse(decoder.decode(frame))
    } catch {
      return false
    }
    if (!isRecord(response) || response.jsonrpc !== '2.0') return false
    if ((response.method === 'vault.approval' || response.method === 'vault.cancel') &&
        !Object.hasOwn(response, 'id')) {
      const params = response.params
      if (!isRecord(params) || !isUuid(params.token)) return false
      if (response.method === 'vault.cancel') {
        this.approvals.get(params.token)?.abort()
      } else {
        if (typeof params.origin !== 'string' || params.origin.length > 255 || this.approvals.has(params.token)) return false
        void this.passwordRequest(child, params.token, params.origin)
      }
      return true
    }
    if (response.method === 'tasks.updated' && !Object.hasOwn(response, 'id')) {
      if (!isTask(response.params)) return false
      if (!this.stopping) this.onTaskUpdate?.(response.params)
      return true
    }
    if (response.method === 'chat.event' && !Object.hasOwn(response, 'id')) {
      const params = response.params
      if (!isRecord(params) || typeof params.id !== 'string') return false
      const parsed = EventSchema.safeParse(params.event)
      if (!parsed.success) return false
      if (!this.stopping) this.pending.get(params.id)?.event?.(parsed.data)
      return true
    }
    if (response.method === 'chat.text' && !Object.hasOwn(response, 'id')) {
      const params = response.params
      if (!isRecord(params) || typeof params.id !== 'string' || !isChatText(params.text)) return false
      if (!this.stopping) this.pending.get(params.id)?.streamText?.(params.text)
      return true
    }
    if (response.method === 'chat.surface' && !Object.hasOwn(response, 'id')) {
      const params = response.params
      if (!isRecord(params) || typeof params.id !== 'string' || !isSurface(params.surface)) return false
      if (!this.stopping) this.pending.get(params.id)?.preview?.(params.surface)
      return true
    }
    if (typeof response.id !== 'string') return false
    const hasResult = Object.hasOwn(response, 'result')
    const hasError = Object.hasOwn(response, 'error')
    if (hasResult === hasError) return false
    const pending = this.pending.get(response.id)
    if (!pending) return this.stopping

    if (hasError) {
      const error = response.error
      if (!isRecord(error) || !Number.isInteger(error.code) || typeof error.message !== 'string') return false
      pending.reject(new Error(error.message))
    } else if (!pending.accept(response.result)) {
      return false
    }

    clearTimeout(pending.timer)
    this.pending.delete(response.id)
    return true
  }

  private retire(child: ChildProcessWithoutNullStreams, error: Error) {
    if (child !== this.child || this.retiring) return
    this.retiring = true
    this.cancelApprovals()
    this.rejectAll(error)
    log('error', 'python_failed', { message: error.message })
    child.kill()
    const force = setTimeout(() => child.kill('SIGKILL'), 1_000)
    child.once('close', () => clearTimeout(force))
  }

  private rejectAll(error: Error) {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    this.pending.clear()
  }
}
