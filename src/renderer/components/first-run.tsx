import { useState } from 'react'
import type { ModelSettings } from '../../shared/ipc'
import { saveModelSettings } from '../model-settings'
import { Button, Heading } from './design'
import { ModelSettingsForm } from './model-settings'

export function FirstRun({ models, resumePersona, onFinish }: {
  models: ModelSettings
  resumePersona: boolean
  onFinish: (models: ModelSettings, persona: string) => Promise<void>
}) {
  const [draft, setDraft] = useState(models)
  const [step, setStep] = useState<'model' | 'persona'>(resumePersona ? 'persona' : 'model')
  const [persona, setPersona] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function finish() {
    setSaving(true)
    setError('')
    try {
      await onFinish(draft, persona.trim())
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Setup could not be completed.')
    } finally {
      setSaving(false)
    }
  }

  return <main className="setup">
    <section className="first-run settings-content">
      {step === 'model' ? <>
        <Heading title="Configure your AI model" description="Choose the model you want to use for chat." />
        <ModelSettingsForm models={draft} onboarding onSave={next => {
          saveModelSettings(next, true)
          setDraft(next)
          setStep('persona')
        }} />
      </> : <>
        <Heading title="Set your persona" description="Tell your assistant about yourself and how you like to work. This becomes your first saved memory." />
        <form className="card" onSubmit={event => {
          event.preventDefault()
          if (!saving && persona.trim()) void finish()
        }}>
          <label className="field">Your persona
            <textarea autoFocus required rows={5} maxLength={2000} value={persona} disabled={saving}
              onChange={event => setPersona(event.target.value)}
              placeholder="I lead a product team and prefer short answers with concrete next steps." />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="spread">
            <Button type="button" className="outline" disabled={saving} onClick={() => setStep('model')}>Back</Button>
            <Button type="submit" className="primary" disabled={saving || !persona.trim()}>
              {saving ? 'Saving…' : 'Finish setup'}
            </Button>
          </div>
        </form>
      </>}
    </section>
  </main>
}
