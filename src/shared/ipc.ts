import type { AGUIEvent } from '@ag-ui/core'

export const HELLO_WORLD = 'backend:hello-world'
export const FEED_REFRESH = 'backend:feed-refresh'
export const SAVE_PERSONA = 'backend:save-persona'
export const OPEN_EXTERNAL_LINK = 'desktop:open-external-link'

export const CHATGPT_CONNECTION = 'backend:chatgpt-connection'
export const chatGPTStatuses = ['disconnected', 'pending', 'connected', 'declined', 'failed'] as const
export type ChatGPTStatus = typeof chatGPTStatuses[number]
export const chatGPTActions = ['status', 'start', 'cancel', 'disconnect', 'usage'] as const
export type ChatGPTAction = typeof chatGPTActions[number]

export function isChatGPTStatus(value: unknown): value is ChatGPTStatus {
  return chatGPTStatuses.some(status => status === value)
}

export const GOOGLE_CONNECTION = 'backend:google-connection'
const googleStatuses = ['disconnected', 'pending', 'connected', 'failed', 'reauthorize'] as const
export type GoogleStatus = typeof googleStatuses[number]
export const googleActions = ['status', 'start', 'cancel', 'disconnect'] as const
export type GoogleAction = typeof googleActions[number]

export function isGoogleStatus(value: unknown): value is GoogleStatus {
  return googleStatuses.some(status => status === value)
}

export interface Greeting {
  message: string
}

export type GreetingReply =
  | { ok: true; value: Greeting }
  | { ok: false; message: string }

export const CREDENTIAL_VAULT = 'desktop:credential-vault'

export type VaultAction =
  | { action: 'status' }
  | { action: 'save'; origin: string; password: string }
  | { action: 'remove'; origin: string }

export interface VaultStatus {
  available: boolean
  origins: string[]
}

export interface DesktopApi {
  credentialVault(action: VaultAction): Promise<Reply<VaultStatus>>
  googleConnection(action: GoogleAction): Promise<Reply<GoogleStatus>>
  openExternalLink(url: string): Promise<Reply<void>>
  chatGPTConnection(action: ChatGPTAction): Promise<Reply<ChatGPTStatus>>
  helloWorld(): Promise<GreetingReply>
  savePersona(persona: string): Promise<Reply<boolean>>
  sendChat(request: ChatRequest): Promise<Reply<ChatResponse>>
  onChatEvent(listener: (turnId: string, event: AGUIEvent) => void): () => void
  cancelChat(target: RunTarget): Promise<Reply<boolean>>
  chatAction(target: RunAction): Promise<Reply<boolean>>
  saveSurface(request: SurfaceEdit): Promise<Reply<UiSurface>>
  moveChat(request: MoveChatRequest): Promise<Reply<boolean>>
  refreshFeed(workspace: string, conversation: string | null, model: string): Promise<Reply<FeedSnapshot>>
  chatHistory(conversation: string, offset: number): Promise<Reply<ChatHistoryPage>>
  layoutArtifactPreview(bounds: ArtifactPreviewBounds | null): Promise<Reply<void>>
  closeArtifactPreview(): Promise<Reply<void>>
  previewGeneratedFile(conversation: string, fileId: string): Promise<Reply<void>>
  saveGeneratedFile(conversation: string, fileId: string): Promise<Reply<boolean>>
  listDocuments(conversation: string, offset: number): Promise<Reply<DocumentPage>>
  addDocument(conversation: string): Promise<Reply<Greeting | null>>
  listTasks(offset: number): Promise<Reply<TaskPage>>
  getTask(taskId: string): Promise<Reply<TaskSnapshot>>
  cancelTask(taskId: string): Promise<Reply<TaskSnapshot>>
  onTaskUpdate(listener: (task: TaskSnapshot | null) => void): () => void
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isGreeting(value: unknown): value is Greeting {
  return isRecord(value) && typeof value.message === 'string' && [...value.message].length <= 1024
}

export interface FeedItem {
  topic: string
  title: string
  summary: string
  url: string
}

export interface FeedSnapshot {
  status: 'ready' | 'no_chat' | 'offline' | 'updating'
  generated_at: string | null
  items: FeedItem[]
}

export function isFeedSnapshot(value: unknown): value is FeedSnapshot {
  return isRecord(value) && ['ready', 'no_chat', 'offline', 'updating'].some(status => status === value.status) &&
    (value.generated_at === null ||
      (typeof value.generated_at === 'string' && Number.isFinite(Date.parse(value.generated_at)))) &&
    Array.isArray(value.items) && value.items.length <= 3 && value.items.every(item => {
      if (!isRecord(item) || typeof item.topic !== 'string' || typeof item.title !== 'string' ||
          typeof item.summary !== 'string' || typeof item.url !== 'string' || [...item.url].length > 2048) return false
      const url = URL.parse(item.url)
      return !!url && !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:')
    })
}

export interface ModelSettings {
  chatModel: string
  taskModel: string
}

export interface ChatExtensions {
  mcpServers: { name: string; url: string }[]
  skillLibraries: string[]
}

export function isChatExtensions(value: unknown): value is ChatExtensions {
  if (!isRecord(value) || !Array.isArray(value.mcpServers) || value.mcpServers.length > 6 ||
      !Array.isArray(value.skillLibraries) || value.skillLibraries.length > 4) return false
  const names = new Set<string>()
  for (const server of value.mcpServers) {
    if (!isRecord(server) || typeof server.name !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(server.name) ||
        server.name !== server.name.trim() ||
        names.has(server.name) || typeof server.url !== 'string' || server.url.length > 1024 ||
        !/^https?:\/\/[^/]/i.test(server.url) || /[^!-~]|[\\#]/.test(server.url)) return false
    const url = URL.parse(server.url)
    if (!url || !url.hostname || url.username || url.password || url.hash) return false
    names.add(server.name)
  }
  return value.skillLibraries.every(path => typeof path === 'string' && path.length <= 512 &&
    !/[\u0000-\u001f]/.test(path) && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path)) &&
    new Set(value.skillLibraries).size === value.skillLibraries.length
}

export interface ChatRequest {
  turnId: string
  message: string
  conversation: string
  models: ModelSettings
  extensions?: ChatExtensions
}

export interface RunTarget {
  conversation: string
  runId: string
}

export interface RunAction extends RunTarget {
  action: {
    surfaceId: string
    sourceComponentId: 'submit'
    name: 'submitAnswer'
    context: { answer: string }
  }
}

export function isRunTarget(value: unknown): value is RunTarget {
  return isRecord(value) && isUuid(value.conversation) && isUuid(value.runId)
}

export function isRunAction(value: unknown): value is RunAction {
  if (!isRecord(value) || !isRecord(value.action) || !isRunTarget(value)) return false
  const action = value.action
  return action.surfaceId === value.runId && action.sourceComponentId === 'submit' &&
    action.name === 'submitAnswer' && isRecord(action.context) && Object.keys(action.context).length === 1 &&
    typeof action.context.answer === 'string' && action.context.answer.trim().length > 0 &&
    [...action.context.answer].length <= 80
}

export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 &&
    (value === '' || value === 'test' || /^[a-z0-9_/-]+:[^\s]+$/.test(value))
}

export function isModelSettings(value: unknown): value is ModelSettings {
  return isRecord(value) && isModelId(value.chatModel) && isModelId(value.taskModel)
}

export function isChatRequest(value: unknown): value is ChatRequest {
  return isRecord(value) && typeof value.message === 'string' &&
    value.message.trim().length > 0 && [...value.message.trim()].length <= 500 &&
    typeof value.conversation === 'string' && /^[0-9a-f-]{36}$/.test(value.conversation) &&
    isUuid(value.turnId) && isModelSettings(value.models) &&
    (value.extensions === undefined || isChatExtensions(value.extensions))
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
}

export interface UiSurface {
  id: string
  version: 1
  event: {
    type: 'STATE_SNAPSHOT'
    snapshot: {
      kind: 'checklist'
      title: string
      items: { label: string; checked: boolean }[]
      files: { id: string; name: string }[]
    }
  }
}

export interface GeneratedFile {
  id: string
  name: string
}

function isGeneratedFiles(value: unknown): value is GeneratedFile[] | undefined {
  return value === undefined || (Array.isArray(value) && value.length <= 8 &&
    value.every(file => isRecord(file) && isUuid(file.id) &&
      typeof file.name === 'string' && isGeneratedFilename(file.name)))
}

export function isGeneratedFilename(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9 _-]{0,55}\.(html|md|pdf)$/.test(name)
}

export interface ArtifactPreviewBounds {
  x: number
  y: number
  width: number
  height: number
}

export function isArtifactPreviewBounds(value: unknown): value is ArtifactPreviewBounds {
  return isRecord(value) && [value.x, value.y, value.width, value.height].every(
    coordinate => typeof coordinate === 'number' && Number.isSafeInteger(coordinate) && coordinate >= 0 && coordinate <= 100_000,
  )
}

export const ARTIFACT_PREVIEW_LAYOUT = 'desktop:artifact-preview-layout'
export const ARTIFACT_PREVIEW_CLOSE = 'desktop:artifact-preview-close'
export const GENERATED_FILE_PREVIEW = 'desktop:generated-file-preview'
export const GENERATED_FILE_SAVE = 'backend:generated-file-save'

export interface ChatResponse extends Greeting {
  files?: GeneratedFile[]
  cancelled?: true
  intermediate?: string
  surface?: UiSurface
}

export interface SurfaceEdit {
  conversation: string
  surfaceId: string
  event: { type: 'STATE_DELTA'; delta: { op: 'replace'; path: string; value: boolean }[] }
}

export function isSurface(value: unknown): value is UiSurface {
  if (!isRecord(value) || !isUuid(value.id) || value.version !== 1 ||
      !isRecord(value.event) || value.event.type !== 'STATE_SNAPSHOT') return false
  const snapshot = value.event.snapshot
  return isRecord(snapshot) && snapshot.kind === 'checklist' && typeof snapshot.title === 'string' &&
    Array.isArray(snapshot.items) && snapshot.items.length >= 1 && snapshot.items.length <= 8 &&
    snapshot.items.every(item => isRecord(item) && typeof item.label === 'string' && typeof item.checked === 'boolean') &&
    Array.isArray(snapshot.files) && snapshot.files.length <= 2 &&
    snapshot.files.every(file => isRecord(file) && isUuid(file.id) && typeof file.name === 'string')
}

export function isSurfaceEdit(value: unknown): value is SurfaceEdit {
  if (!isRecord(value) || !isUuid(value.conversation) || !isUuid(value.surfaceId) ||
      !isRecord(value.event) || value.event.type !== 'STATE_DELTA') return false
  const delta = value.event.delta
  return Array.isArray(delta) && delta.length >= 1 && delta.length <= 8 &&
    delta.every(change => isRecord(change) && change.op === 'replace' &&
      typeof change.path === 'string' && /^\/items\/[0-7]\/checked$/.test(change.path) &&
      typeof change.value === 'boolean')
}

export function isChatResponse(value: unknown): value is ChatResponse {
  return isRecord(value) && typeof value.message === 'string' && isIntermediateText(value.intermediate) &&
    (value.cancelled === undefined || value.cancelled === true) && isGeneratedFiles(value.files) &&
    (value.surface === undefined || isSurface(value.surface))
}

export function isChatText(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && [...value].length <= 1502)
}

function isIntermediateText(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && [...value].length <= 500)
}

export const CHAT_EVENT = 'backend:chat-event'
export const CHAT_CANCEL = 'backend:chat-cancel'
export const CHAT_ACTION = 'backend:chat-action'
export const SURFACE_SAVE = 'backend:surface-save'

export interface ChatHistoryPage {
  turns: { message: string; reply: string; intermediate?: string; surface?: UiSurface; files?: GeneratedFile[] }[]
  next_offset: number | null
}

export function isChatHistoryPage(value: unknown): value is ChatHistoryPage {
  return isRecord(value) && Array.isArray(value.turns) && value.turns.length <= 1 &&
    value.turns.every((turn) => isRecord(turn) && typeof turn.message === 'string' &&
      typeof turn.reply === 'string' && isIntermediateText(turn.intermediate) && isGeneratedFiles(turn.files) &&
      (turn.surface === undefined || isSurface(turn.surface))) &&
    (value.next_offset === null || (typeof value.next_offset === 'number' &&
      Number.isSafeInteger(value.next_offset) && value.next_offset > 0))
}

export const CHAT_MOVE = 'backend:chat-move'

export interface MoveChatRequest {
  source: string
  destination: string
  count: number
  selected: number[]
}

export function isMoveChatRequest(value: unknown): value is MoveChatRequest {
  if (!isRecord(value)) return false
  const { source, destination, count, selected } = value
  return isUuid(source) && isUuid(destination) && source !== destination &&
    typeof count === 'number' && Number.isSafeInteger(count) && count > 0 &&
    Array.isArray(selected) && selected.length > 0 && selected.length <= count &&
    selected.every(i => Number.isSafeInteger(i) && i >= 0 && i < count) &&
    new Set(selected).size === selected.length
}

export const CHAT_HISTORY = 'backend:chat-history'
export interface DocumentPage {
  names: string[]
  next_offset: number | null
}

export function isDocumentPage(value: unknown): value is DocumentPage {
  return isRecord(value) && Array.isArray(value.names) && value.names.length <= 5 &&
    value.names.every(name => typeof name === 'string') &&
    (value.next_offset === null || (typeof value.next_offset === 'number' && Number.isSafeInteger(value.next_offset) && value.next_offset > 0))
}

export const DOCUMENT_LIST = 'backend:document-list'
export const DOCUMENT_ADD = 'backend:document-add'
export const CHAT_SEND = 'backend:chat-send'
export const TASK_LIST = 'backend:task-list'
export const TASK_GET = 'backend:task-get'
export const TASK_CANCEL = 'backend:task-cancel'
export const TASK_UPDATE = 'backend:task-update'

const taskStatuses = ['queued', 'running', 'completed', 'failed', 'cancelled'] as const

export interface TaskSnapshot {
  id: string
  prompt: string
  status: typeof taskStatuses[number]
  progress: number
  result: string | null
  error: string | null
}

export interface TaskPage {
  tasks: TaskSnapshot[]
  next_offset: number | null
}

export type Reply<T> = { ok: true; value: T } | { ok: false; message: string }

export function isTask(value: unknown): value is TaskSnapshot {
  return isRecord(value) && typeof value.id === 'string' && typeof value.prompt === 'string' &&
    taskStatuses.some((status) => status === value.status) &&
    typeof value.progress === 'number' && Number.isInteger(value.progress) &&
    value.progress >= 0 && value.progress <= 100 &&
    (value.result === null || typeof value.result === 'string') &&
    (value.error === null || typeof value.error === 'string')
}

export function isTaskPage(value: unknown): value is TaskPage {
  return isRecord(value) && Array.isArray(value.tasks) && value.tasks.every(isTask) &&
    (value.next_offset === null || (typeof value.next_offset === 'number' &&
      Number.isSafeInteger(value.next_offset) && value.next_offset > 0))
}
