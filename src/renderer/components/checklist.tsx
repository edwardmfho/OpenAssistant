import { useState } from 'react'
import type { GeneratedFile, SurfaceEdit, UiSurface } from '../../shared/ipc'
import { Button } from './design'

export interface ChatReply {
  text: string
  intermediate?: string
  status?: 'queued' | 'working' | 'tools' | 'replying' | 'awaiting_input'
  cancelled?: boolean
  messageId?: string
  reasoning?: { messageId: string; text: string }
  tools?: Record<string, string>
  runId?: string
  a2ui?: unknown
  error?: boolean
  files?: GeneratedFile[]
  surface?: UiSurface
  preview?: boolean
}

export function Checklist({ surface, preview, conversation, onSaved }: {
  surface: UiSurface
  preview?: boolean
  conversation: string
  onSaved: (surface: UiSurface) => void
}) {
  const { title, items, files } = surface.event.snapshot
  const [draft, setDraft] = useState<boolean[]>(() => items.map(item => item.checked))
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const delta: SurfaceEdit['event']['delta'] = items.flatMap((item, index) =>
    item.checked === draft[index] ? [] : [{ op: 'replace', path: `/items/${index}/checked`, value: draft[index] }],
  )

  async function save() {
    setSaving(true)
    setStatus('')
    try {
      const response = await window.desktop.saveSurface({
        conversation,
        surfaceId: surface.id,
        event: { type: 'STATE_DELTA', delta },
      })
      if (response.ok) {
        onSaved(response.value)
        setDraft(response.value.event.snapshot.items.map(item => item.checked))
        setStatus('Saved.')
      } else {
        setStatus(response.message)
      }
    } catch {
      setStatus('Could not save the checklist.')
    } finally {
      setSaving(false)
    }
  }

  return <article className="artifact generated-checklist">
    <h3>{title}</h3>
    <p>{draft.filter(Boolean).length} of {items.length} items complete</p>
    <fieldset disabled={preview || saving} aria-label={title}>
      {items.map((item, index) => <label key={index} className="row">
        <input type="checkbox" checked={draft[index]} onChange={event => {
          const checked = event.currentTarget.checked
          setDraft(current => current.map((value, i) => i === index ? checked : value))
          setStatus('')
        }} />
        {item.label}
      </label>)}
      <Button className="outline" disabled={delta.length === 0} onClick={save}>Save checklist</Button>
    </fieldset>
    {files.length > 0 && <ul aria-label="Referenced files">{files.map(file => <li key={file.id}>{file.name}</li>)}</ul>}
    {status && <small role="status">{status}</small>}
  </article>
}
