import { useState } from 'react'
import { isModelSettings, type ModelSettings } from '../../shared/ipc'
import { ChatGPTConnection } from './chatgpt-connection'
import { Button } from './design'

export function ModelSettingsForm({ models, onSave, onboarding = false }: {
  models: ModelSettings
  onSave: (models: ModelSettings) => void
  onboarding?: boolean
}) {
  const [draft, setDraft] = useState(models)
  const [status, setStatus] = useState<{ text: string; error: boolean }>()

  function useChatGPTPlan() {
    const next = { ...models, chatModel: 'openai-chatgpt:gpt-6.1-sol' }
    if (onboarding) {
      setDraft(current => ({ ...current, chatModel: next.chatModel }))
      setStatus(undefined)
      return
    }
    try {
      onSave(next)
      setDraft(current => ({ ...current, chatModel: next.chatModel }))
      setStatus({ text: 'ChatGPT plan selected for chat.', error: false })
    } catch {
      setStatus({ text: 'Model settings could not be saved on this device.', error: true })
    }
  }

  return <>
    <ChatGPTConnection usePlan={useChatGPTPlan} usingPlan={(onboarding ? draft : models).chatModel.startsWith('openai-chatgpt:')} />
    <form className="card" onSubmit={event => {
        event.preventDefault()
        const next = { chatModel: draft.chatModel.trim(), taskModel: draft.taskModel.trim() }
        if (!isModelSettings(next)) {
          setStatus({ text: 'Enter a model ID in provider:model format.', error: true })
          return
        }
        try {
          onSave(next)
          setDraft(next)
          setStatus({ text: 'Model settings saved.', error: false })
        } catch {
          setStatus({ text: 'Model settings could not be saved on this device.', error: true })
        }
    }}>
      <h3>Models</h3>
      <p>Enter a Pydantic AI model ID. Configure authentication through your model provider.</p>
      <label className="field">Chat model
        <input value={draft.chatModel} placeholder="Offline demo" maxLength={256} spellCheck={false}
          onChange={event => { setDraft({ ...draft, chatModel: event.target.value }); setStatus(undefined) }} />
        <small>For example, anthropic:claude-sonnet-4-6. Clear the field to use the offline demo.</small>
      </label>
      <label className="field">Background task model
        <input value={draft.taskModel} placeholder="Use chat model" maxLength={256} spellCheck={false}
          onChange={event => { setDraft({ ...draft, taskModel: event.target.value }); setStatus(undefined) }} />
        <small>Leave blank to use the chat model. Background tasks require tool calling.</small>
      </label>
      <Button type="submit" className="primary">{onboarding
        ? draft.chatModel.trim() ? 'Continue to persona' : 'Use offline demo for chat'
        : 'Save models'}</Button>
      {status && <p role={status.error ? 'alert' : 'status'}>{status.text}</p>}
    </form>
  </>
}
