import { isModelSettings, isRecord, type ModelSettings } from '../shared/ipc'

const storageKey = 'openassistant.model-settings'

export function loadModelSettings(): { models: ModelSettings; saved: boolean; onboardingPending: boolean } {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (isRecord(saved) && isModelSettings(saved)) return {
      models: { chatModel: saved.chatModel, taskModel: saved.taskModel },
      saved: true,
      onboardingPending: saved.onboardingPending === true,
    }
  } catch {
    // Missing or unreadable settings use the offline default.
  }
  return { models: { chatModel: '', taskModel: '' }, saved: false, onboardingPending: false }
}

export function saveModelSettings(settings: ModelSettings, onboardingPending = false) {
  localStorage.setItem(storageKey, JSON.stringify({ ...settings, onboardingPending }))
}
