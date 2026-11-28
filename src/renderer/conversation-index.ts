import { defaultWorkspace } from './workspace-registry'
import { isMoveChatRequest, isRecord, type MoveChatRequest } from '../shared/ipc'

const legacyDemoCount = 6
const storageKey = 'openassistant.conversation-index'

export interface Space {
  title: string
  type: string
  description: string
  date: string
  agents: number
  artifacts: number
}

export interface PendingMove {
  request: MoveChatRequest
  space: Space
}

interface ConversationIndex {
  spaces: Space[]
  ids: Record<number, string>
  pending?: PendingMove
}

function isSpace(space: unknown): space is Space {
  return isRecord(space) && typeof space.title === 'string' && typeof space.type === 'string' &&
    typeof space.description === 'string' && typeof space.date === 'string' &&
    typeof space.agents === 'number' && typeof space.artifacts === 'number'
}

function workspaceStorageKey(workspaceId: string) {
  return workspaceId === defaultWorkspace.id ? storageKey : storageKey + '.' + workspaceId
}

export function loadConversationIndex(workspaceId = defaultWorkspace.id): ConversationIndex {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(workspaceStorageKey(workspaceId)) ?? 'null')
    if (isRecord(saved) && isRecord(saved.ids) && Array.isArray(saved.spaces) &&
        Object.values(saved.ids).every(id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)) &&
        saved.spaces.every(isSpace)) {
      const pending = saved.pending
      const spaces = [...saved.spaces]
      const savedSpaceCount = spaces.length
      const ids = saved.ids as Record<number, string>
      const migratedIds: Record<number, string> = {}
      // Older indexes omitted the six sample spaces from the saved array but counted them in ID keys.
      if (saved.version !== 2) {
        for (const [key, id] of Object.entries(ids)) {
          const index = Number(key)
          if (!Number.isInteger(index)) continue
          if (index === -1) {
            migratedIds[index] = id
          } else if (index >= legacyDemoCount && index - legacyDemoCount < savedSpaceCount) {
            migratedIds[index - legacyDemoCount] = id
          } else if (index >= 0 && index < legacyDemoCount) {
            migratedIds[spaces.length] = id
            spaces.push({ title: 'Recovered conversation', type: 'Conversation', description: '', date: '', agents: 0, artifacts: 0 })
          }
        }
      }
      return {
        ids: saved.version === 2 ? ids : migratedIds,
        spaces,
        pending: isRecord(pending) && isMoveChatRequest(pending.request) && isSpace(pending.space)
          ? { request: pending.request, space: pending.space }
          : undefined,
      }
    }
  } catch {
    // The workspace can still open when local settings are unavailable.
  }
  return { ids: {}, spaces: [] }
}

export function saveConversationIndex(index: ConversationIndex, workspaceId = defaultWorkspace.id) {
  localStorage.setItem(workspaceStorageKey(workspaceId), JSON.stringify({ version: 2, ids: index.ids, spaces: index.spaces, pending: index.pending }))
}
