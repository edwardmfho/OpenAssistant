import type { AGUIEvent } from '@ag-ui/core'
import { contextBridge, ipcRenderer } from 'electron'
import { FEED_REFRESH, SAVE_PERSONA, CREDENTIAL_VAULT, GOOGLE_CONNECTION, CHATGPT_CONNECTION, CHAT_MOVE, CHAT_HISTORY, CHAT_SEND, CHAT_EVENT, CHAT_CANCEL, CHAT_ACTION, DOCUMENT_ADD, DOCUMENT_LIST, ARTIFACT_PREVIEW_LAYOUT, ARTIFACT_PREVIEW_CLOSE, GENERATED_FILE_PREVIEW, GENERATED_FILE_SAVE, HELLO_WORLD, OPEN_EXTERNAL_LINK, SURFACE_SAVE, TASK_CANCEL, TASK_GET, TASK_LIST, TASK_UPDATE, type DesktopApi, type TaskSnapshot } from '../shared/ipc'

const desktop: DesktopApi = {
  credentialVault: action => ipcRenderer.invoke(CREDENTIAL_VAULT, action),
  googleConnection: action => ipcRenderer.invoke(GOOGLE_CONNECTION, action),
  openExternalLink: url => ipcRenderer.invoke(OPEN_EXTERNAL_LINK, url),
  chatGPTConnection: action => ipcRenderer.invoke(CHATGPT_CONNECTION, action),
  helloWorld: () => ipcRenderer.invoke(HELLO_WORLD),
  savePersona: persona => ipcRenderer.invoke(SAVE_PERSONA, persona),
  sendChat: (request) => ipcRenderer.invoke(CHAT_SEND, request),
  saveSurface: (request) => ipcRenderer.invoke(SURFACE_SAVE, request),
  cancelChat: target => ipcRenderer.invoke(CHAT_CANCEL, target),
  chatAction: target => ipcRenderer.invoke(CHAT_ACTION, target),
  onChatEvent: listener => {
    const receive = (_event: Electron.IpcRendererEvent, turnId: string, event: AGUIEvent) => listener(turnId, event)
    ipcRenderer.on(CHAT_EVENT, receive)
    return () => ipcRenderer.removeListener(CHAT_EVENT, receive)
  },
  moveChat: request => ipcRenderer.invoke(CHAT_MOVE, request),
  refreshFeed: (workspace, conversation, model) => ipcRenderer.invoke(FEED_REFRESH, workspace, conversation, model),
  chatHistory: (conversation, offset) => ipcRenderer.invoke(CHAT_HISTORY, conversation, offset),
  layoutArtifactPreview: bounds => ipcRenderer.invoke(ARTIFACT_PREVIEW_LAYOUT, bounds),
  closeArtifactPreview: () => ipcRenderer.invoke(ARTIFACT_PREVIEW_CLOSE),
  previewGeneratedFile: (conversation, fileId) => ipcRenderer.invoke(GENERATED_FILE_PREVIEW, conversation, fileId),
  saveGeneratedFile: (conversation, fileId) => ipcRenderer.invoke(GENERATED_FILE_SAVE, conversation, fileId),
  listDocuments: (conversation, offset) => ipcRenderer.invoke(DOCUMENT_LIST, conversation, offset),
  addDocument: (conversation) => ipcRenderer.invoke(DOCUMENT_ADD, conversation),
  listTasks: (offset) => ipcRenderer.invoke(TASK_LIST, offset),
  getTask: (id) => ipcRenderer.invoke(TASK_GET, id),
  cancelTask: (id) => ipcRenderer.invoke(TASK_CANCEL, id),
  onTaskUpdate: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, task: TaskSnapshot | null) => listener(task)
    ipcRenderer.on(TASK_UPDATE, receive)
    return () => ipcRenderer.removeListener(TASK_UPDATE, receive)
  },
}
contextBridge.exposeInMainWorld('desktop', desktop)
