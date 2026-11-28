import { mkdirSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, type WebContentsView, dialog, ipcMain, net, protocol, session, shell } from 'electron'
import { FEED_REFRESH, isModelId, SAVE_PERSONA, CREDENTIAL_VAULT, isRecord, type VaultAction, GOOGLE_CONNECTION, googleActions, type GoogleAction, CHATGPT_CONNECTION, chatGPTActions, type ChatGPTAction, CHAT_MOVE, isMoveChatRequest, type MoveChatRequest, CHAT_HISTORY, CHAT_SEND, CHAT_EVENT, CHAT_CANCEL, CHAT_ACTION, DOCUMENT_ADD, DOCUMENT_LIST, ARTIFACT_PREVIEW_LAYOUT, ARTIFACT_PREVIEW_CLOSE, isArtifactPreviewBounds, type ArtifactPreviewBounds, GENERATED_FILE_PREVIEW, GENERATED_FILE_SAVE, isGeneratedFilename, isUuid, HELLO_WORLD, isChatRequest, isRunAction, isRunTarget, isSurfaceEdit, OPEN_EXTERNAL_LINK, SURFACE_SAVE, TASK_CANCEL, TASK_GET, TASK_LIST, TASK_UPDATE, type ChatRequest, type RunAction, type RunTarget, type Reply, type SurfaceEdit } from '../shared/ipc'
import { createArtifactPreview } from './artifact-preview'
import { Backend } from './backend'
import { CredentialVault, loginOrigin } from './credential-vault'
import { log } from './log'

const devUrl = !app.isPackaged && process.env.OPENASSISTANT_DEV_URL
if (devUrl && !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(devUrl)) {
  throw new Error('Development renderer must use a loopback URL')
}
const rendererRoot = join(__dirname, '..', 'renderer')
const trustedUrl = devUrl || 'app://renderer/index.html'

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

function registerRendererProtocol() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.host !== 'renderer' || url.username || url.password ||
        url.search || !/^\/(?:index\.html|assets\/[\w.-]+\.(?:js|css|woff2|png))$/.test(url.pathname)) {
      return new Response(null, { status: 404 })
    }
    const file = pathToFileURL(join(rendererRoot, url.pathname.slice(1)))
    return net.fetch(file.href)
  })
}

let window: BrowserWindow | undefined
let artifactPreview: WebContentsView | undefined
let artifactRequest = 0

function closeArtifactPreview() {
  artifactRequest++
  if (!artifactPreview) return
  window?.contentView.removeChildView(artifactPreview)
  artifactPreview.webContents.close()
  artifactPreview = undefined
}

let backend: Backend | undefined
let quitting = false
let stopped = false

async function openWindow() {
  const current = new BrowserWindow({
    title: 'OpenAssistant',
    icon: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), app.isPackaged ? 'octopus-icon.png' : 'assets/octopus-icon.png'),
    width: 1440,
    height: 960,
    minWidth: 360,
    minHeight: 420,
    backgroundColor: '#fbfaf7',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: !app.isPackaged,
    },
  })
  window = current
  current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  current.webContents.on('will-frame-navigate', (event) => event.preventDefault())
  current.webContents.on('will-redirect', (event) => event.preventDefault())
  current.on('close', closeArtifactPreview)
  current.on('closed', () => { window = undefined })
  await current.loadURL(trustedUrl)
}

function startupFailed(error: unknown) {
  log('error', 'electron_startup_failed', { message: String(error) })
  process.exitCode = 1
  app.quit()
}

app.whenReady().then(async () => {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    if (!window || quitting) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })
  if (!devUrl) registerRendererProtocol()
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  session.defaultSession.setPermissionCheckHandler(() => false)

  const root = app.isPackaged
    ? join(process.resourcesPath, 'python-backend')
    : join(app.getAppPath(), 'backend')
  const interpreter = app.isPackaged
    ? join(root, 'python', ...(process.platform === 'win32' ? ['python.exe'] : ['bin', 'python3']))
    : join(root, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']))
  const data = app.getPath('userData')
  mkdirSync(data, { recursive: true })
  const vault = new CredentialVault(data)
  // Allow for a cold import of the staged Python dependencies on the first request.
  const service = new Backend(interpreter, join(root, 'bootstrap.py'), data, 15_000, (task) => {
    const contents = window?.webContents
    if (!quitting && contents && !contents.isDestroyed() && contents.getURL() === trustedUrl) {
      contents.send(TASK_UPDATE, task)
    }
  }, data, async (origin, signal) => {
    const parent = window
    if (!parent || parent.isDestroyed() || quitting || loginOrigin(origin) !== origin) return null
    const encrypted = vault.ciphertext(origin)
    if (!encrypted) return null
    const decision = await dialog.showMessageBox(parent, {
      type: 'question',
      title: 'Use saved password',
      message: `Fill the saved password for ${origin}?`,
      detail: 'This approval covers one fill in Chrome. Review and submit the sign-in form in Chrome.',
      buttons: ['Reject', 'Approve once'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    })
    if (decision.response !== 1 || signal.aborted || quitting || parent.isDestroyed()) return null
    return vault.approvedPassword(origin, encrypted)
  })
  backend = service
  service.start()

  function handle<T, Args extends unknown[]>(
    channel: string,
    validate: (args: unknown[]) => args is Args,
    operation: (...args: Args) => Promise<T>,
  ) {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Reply<T>> => {
      const sender = event.senderFrame
      if (!window || event.sender !== window.webContents || sender !== window.webContents.mainFrame ||
          sender?.url !== trustedUrl || !validate(args)) {
        return { ok: false, message: 'Request denied.' }
      }
      try {
        return { ok: true, value: await operation(...args) }
      } catch (error) {
        log('warn', 'backend_request_failed', channel === CREDENTIAL_VAULT ? { channel } : { channel, message: String(error) })
        return { ok: false, message: channel === CREDENTIAL_VAULT ? 'Could not access the encrypted vault.' :
          error instanceof Error ? error.message : 'Backend request failed.' }
      }
    })
  }

  function isUuidArgument(args: unknown[]): args is [string] {
    return args.length === 1 && typeof args[0] === 'string' &&
      /^[0-9a-f-]{36}$/.test(args[0])
  }

  handle(CREDENTIAL_VAULT, (args): args is [VaultAction] => {
    const [request] = args
    if (args.length !== 1 || !isRecord(request)) return false
    if (request.action === 'status') return true
    if (!loginOrigin(request.origin)) return false
    return request.action === 'remove' || (request.action === 'save' &&
      typeof request.password === 'string' && request.password.length > 0 &&
      request.password.length <= 1024 && !/[\r\n]/.test(request.password))
  }, async (request) => {
    if (request.action !== 'status') {
      const origin = loginOrigin(request.origin)!
      if (request.action === 'save') vault.save(origin, request.password)
      else vault.remove(origin)
    }
    return vault.status()
  })

  handle(GOOGLE_CONNECTION, (args): args is [GoogleAction] =>
    args.length === 1 && googleActions.some(action => action === args[0]), async (action) => {
    if (action !== 'start') return service.googleStatus(action)
    if (!window) throw new Error('OpenAssistant window is unavailable.')
    const configuredClient = process.env.OPENASSISTANT_GOOGLE_OAUTH_CLIENT
    let clientFile = configuredClient ? resolve(configuredClient) : undefined
    if (!clientFile) {
      const selection = await dialog.showOpenDialog(window, {
        title: 'Select Google OAuth Desktop app credentials',
        properties: ['openFile'],
        filters: [{ name: 'Google OAuth client', extensions: ['json'] }],
      })
      if (selection.canceled || !selection.filePaths[0]) return service.googleStatus('status')
      clientFile = selection.filePaths[0]
    }
    const authorizationUrl = await service.googleStart(clientFile)
    try {
      await shell.openExternal(authorizationUrl)
    } catch {
      await service.googleStatus('cancel')
      throw new Error('Could not open Google sign-in in your browser.')
    }
    return service.googleStatus('status')
  })
  handle(CHATGPT_CONNECTION, (args): args is [ChatGPTAction] =>
    args.length === 1 && chatGPTActions.some(action => action === args[0]), async (action) => {
    if (action === 'usage') {
      await shell.openExternal('https://chatgpt.com/settings/usage')
      return service.chatGPTStatus('status')
    }
    if (action !== 'start') return service.chatGPTStatus(action)
    const authorizationUrl = await service.chatGPTStart()
    try {
      await shell.openExternal(authorizationUrl)
    } catch {
      await service.chatGPTStatus('cancel')
      throw new Error('Could not open ChatGPT sign-in in your browser.')
    }
    return service.chatGPTStatus('status')
  })
  handle(HELLO_WORLD, (args): args is [] => args.length === 0, () => service.helloWorld())
  handle(SAVE_PERSONA, (args): args is [string] =>
    args.length === 1 && typeof args[0] === 'string' &&
    args[0].trim().length > 0 && [...args[0].trim()].length <= 2000,
  persona => service.savePersona(persona.trim()))
  handle(OPEN_EXTERNAL_LINK, (args): args is [string] => {
    if (args.length !== 1 || typeof args[0] !== 'string') return false
    const url = URL.parse(args[0])
    return url?.protocol === 'https:' || url?.protocol === 'http:'
  }, async (url) => shell.openExternal(new URL(url).href))
  handle(CHAT_SEND, (args): args is [ChatRequest] => args.length === 1 && isChatRequest(args[0]),
    ({ message, conversation, models, turnId, extensions }) => service.runChat(message.trim(), conversation, models, turnId, (event) => {
      const contents = window?.webContents
      if (!quitting && contents && !contents.isDestroyed() && contents.getURL() === trustedUrl) {
        contents.send(CHAT_EVENT, turnId, event)
      }
    }, extensions))
  handle(CHAT_CANCEL, (args): args is [RunTarget] => args.length === 1 && isRunTarget(args[0]),
    target => service.cancelChat(target))
  handle(CHAT_ACTION, (args): args is [RunAction] => args.length === 1 && isRunAction(args[0]),
    target => service.chatAction(target))
  handle(SURFACE_SAVE, (args): args is [SurfaceEdit] => args.length === 1 && isSurfaceEdit(args[0]),
    (edit) => service.saveSurface(edit))
  handle(TASK_LIST, (args): args is [number] =>
    args.length === 1 && typeof args[0] === 'number' &&
    Number.isSafeInteger(args[0]) && args[0] >= 0,
  (offset) => service.listTasks(offset))
  handle(CHAT_MOVE, (args): args is [MoveChatRequest] => args.length === 1 && isMoveChatRequest(args[0]),
    request => service.moveChat(request))
  handle(FEED_REFRESH, (args): args is [string, string | null, string] =>
    args.length === 3 && (args[0] === 'default' || isUuid(args[0])) &&
    (args[1] === null || isUuid(args[1])) && isModelId(args[2]),
  (workspace, conversation, model) => service.refreshFeed(workspace, conversation, model))
  handle(CHAT_HISTORY, (args): args is [string, number] =>
    args.length === 2 && isUuidArgument(args.slice(0, 1)) &&
    typeof args[1] === 'number' && Number.isSafeInteger(args[1]) && args[1] >= 0,
  (conversation, offset) => service.chatHistory(conversation, offset))
  handle(ARTIFACT_PREVIEW_LAYOUT, (args): args is [ArtifactPreviewBounds | null] =>
    args.length === 1 && (args[0] === null || isArtifactPreviewBounds(args[0])), async bounds => {
    if (!window || !artifactPreview) return
    if (bounds) {
      const [width, height] = window.getContentSize()
      const zoom = window.webContents.getZoomFactor()
      const x = Math.round(bounds.x * zoom)
      const y = Math.round(bounds.y * zoom)
      const clippedWidth = Math.min(Math.round((bounds.x + bounds.width) * zoom) - x, width - x)
      const clippedHeight = Math.min(Math.round((bounds.y + bounds.height) * zoom) - y, height - y)
      if (clippedWidth > 0 && clippedHeight > 0) {
        artifactPreview.setBounds({ x, y, width: clippedWidth, height: clippedHeight })
        artifactPreview.setVisible(true)
        return
      }
    }
    artifactPreview.setVisible(false)
  })
  handle(ARTIFACT_PREVIEW_CLOSE, (args): args is [] => args.length === 0, async () => closeArtifactPreview())
  handle(GENERATED_FILE_PREVIEW, (args): args is [string, string] =>
    args.length === 2 && args.every(isUuid), async (conversation, fileId) => {
    const parent = window
    if (!parent) throw new Error('The main window is closed.')
    closeArtifactPreview()
    const request = artifactRequest
    const { message: name } = await service.generatedFile(conversation, fileId)
    if (!isGeneratedFilename(name)) throw new Error('Invalid generated filename.')
    if (request !== artifactRequest) return
    const preview = await createArtifactPreview(name, join(data, 'artifacts', fileId))
    if (request !== artifactRequest || parent.isDestroyed()) {
      preview.webContents.close()
      return
    }
    preview.setVisible(false)
    parent.contentView.addChildView(preview)
    artifactPreview = preview
  })
  handle(GENERATED_FILE_SAVE, (args): args is [string, string] =>
    args.length === 2 && args.every(isUuid), async (conversation, fileId) => {
    if (!window) return false
    const { message: name } = await service.generatedFile(conversation, fileId)
    if (!isGeneratedFilename(name)) throw new Error('Invalid generated filename.')
    const selection = await dialog.showSaveDialog(window, { defaultPath: join(app.getPath('downloads'), name) })
    if (selection.canceled || !selection.filePath) return false
    await copyFile(join(data, 'artifacts', fileId), selection.filePath)
    return true
  })
  handle(DOCUMENT_LIST, (args): args is [string, number] => args.length === 2 && isUuid(args[0]) &&
    typeof args[1] === 'number' && Number.isSafeInteger(args[1]) && args[1] >= 0,
  (conversation, offset) => service.listDocuments(conversation, offset))
  handle(DOCUMENT_ADD, isUuidArgument, async (conversation) => {
    if (!window) return null
    const selection = await dialog.showOpenDialog(window, { properties: ['openFile'] })
    const [path] = selection.filePaths
    return selection.canceled || !path ? null : service.addDocument(conversation, path)
  })
  handle(TASK_GET, isUuidArgument, (id) => service.getTask(id))
  handle(TASK_CANCEL, isUuidArgument, (id) => service.cancelTask(id))

  await openWindow()
  app.on('activate', () => {
    if (!window && !quitting) void openWindow().catch(startupFailed)
  })
}).catch(startupFailed)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  if (!backend || stopped) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  void backend.stop().finally(() => {
    stopped = true
    app.quit()
  })
})
