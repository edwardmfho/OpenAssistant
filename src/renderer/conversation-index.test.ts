import { afterEach, expect, it, vi } from 'vitest'
import { loadConversationIndex, saveConversationIndex } from './conversation-index'
import { defaultWorkspace, loadWorkspaces, saveWorkspaces } from './workspace-registry'

afterEach(() => vi.unstubAllGlobals())

it('removes sample spaces while retaining existing conversation IDs', () => {
  const mainId = '11111111-1111-4111-8111-111111111111'
  const recoveredId = '22222222-2222-4222-8222-222222222222'
  const savedId = '33333333-3333-4333-8333-333333333333'
  let value: string | null = null
  vi.stubGlobal('localStorage', {
    getItem: () => value,
    setItem: (_key: string, next: string) => { value = next },
  })
  expect(loadConversationIndex().spaces).toEqual([])

  const savedSpace = { title: 'My space', type: 'Conversation', description: '', date: '', agents: 0, artifacts: 0 }
  value = JSON.stringify({ ids: { '-1': mainId, 1: recoveredId, 6: savedId }, spaces: [savedSpace] })

  const migrated = loadConversationIndex()
  expect(migrated.spaces.map(space => space.title)).toEqual(['My space', 'Recovered conversation'])
  expect(migrated.ids).toEqual({ '-1': mainId, 0: savedId, 1: recoveredId })
  saveConversationIndex(migrated)
  expect(loadConversationIndex()).toEqual(migrated)
})

it('restores the selected workspace and keeps its conversation index separate', () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
  })

  const original = { spaces: [], ids: { '-1': '11111111-1111-4111-8111-111111111111' } }
  saveConversationIndex(original)
  const workspace = { id: '22222222-2222-4222-8222-222222222222', name: 'Research' }
  const registry = { activeId: workspace.id, workspaces: [defaultWorkspace, workspace] }
  saveWorkspaces(registry)

  expect(loadWorkspaces()).toEqual(registry)
  expect(loadConversationIndex(workspace.id)).toEqual({ spaces: [], ids: {} })

  const research = { spaces: [], ids: { '-1': '33333333-3333-4333-8333-333333333333' } }
  saveConversationIndex(research, workspace.id)
  expect(loadConversationIndex(loadWorkspaces().activeId)).toEqual(research)
  expect(loadConversationIndex()).toEqual(original)
})
