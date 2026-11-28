import { isRecord } from '../shared/ipc'

export interface Workspace {
  id: string
  name: string
}

export const defaultWorkspace: Workspace = { id: 'default', name: 'Local workspace' }
const storageKey = 'openassistant.workspaces'

export interface WorkspaceRegistry {
  activeId: string
  workspaces: Workspace[]
}

function isWorkspace(value: unknown): value is Workspace {
  return isRecord(value) && typeof value.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(value.id) && typeof value.name === 'string' && !!value.name.trim()
}

export function loadWorkspaces(): WorkspaceRegistry {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (isRecord(saved) && Array.isArray(saved.workspaces) && saved.workspaces.every(isWorkspace)) {
      const workspaces = [defaultWorkspace, ...saved.workspaces]
      const active = workspaces.find(({ id }) => id === saved.activeId) ?? defaultWorkspace
      return { workspaces, activeId: active.id }
    }
  } catch {
    // Use the original workspace if the registry is unavailable.
  }
  return { workspaces: [defaultWorkspace], activeId: defaultWorkspace.id }
}

export function saveWorkspaces({ activeId, workspaces }: WorkspaceRegistry) {
  localStorage.setItem(storageKey, JSON.stringify({ activeId, workspaces: workspaces.slice(1) }))
}
