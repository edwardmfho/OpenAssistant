import { useEffect, useState, type FormEvent } from 'react'
import type { VaultAction, VaultStatus } from '../../shared/ipc'
import { Button } from './design'

export function CredentialVault() {
  const [status, setStatus] = useState<VaultStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!window.desktop?.credentialVault) {
      setError('The credential vault is available in the desktop app.')
      return
    }
    let active = true
    void window.desktop.credentialVault({ action: 'status' }).then(reply => {
      if (!active) return
      if (reply.ok) setStatus(reply.value)
      else setError(reply.message)
    }, () => { if (active) setError('Could not load the vault.') })
    return () => { active = false }
  }, [])

  async function update(request: VaultAction) {
    setBusy(true)
    setError('')
    try {
      const reply = await window.desktop.credentialVault(request)
      if (reply.ok) setStatus(reply.value)
      else setError(reply.message)
    } catch {
      setError('Could not update the vault.')
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const origin = String(fields.get('origin'))
    const password = String(fields.get('password'))
    form.reset()
    void update({ action: 'save', origin, password })
  }

  return <>
    <h3>Saved website passwords</h3>
    <p>Store one password per HTTPS site. Approve each fill in the desktop prompt, then finish signing in in Chrome.</p>
    {status?.available === false && <p role="status">Unlock your OS keyring and restart OpenAssistant to enable the vault.</p>}
    <form onSubmit={save} autoComplete="off">
      <label className="field">Website origin<input name="origin" type="url" placeholder="https://example.com" maxLength={255} required /></label>
      <label className="field">Password<input name="password" type="password" autoComplete="new-password" maxLength={1024} required /></label>
      <Button type="submit" className="primary" disabled={busy || !status?.available}>Save or replace password</Button>
    </form>
    {status?.origins.map(origin => <div className="spread setting-row" key={origin}>
      <span>{origin}</span>
      <Button type="button" className="outline" disabled={busy} aria-label={`Remove password for ${origin}`}
        onClick={() => void update({ action: 'remove', origin })}>Remove</Button>
    </div>)}
    {error && <p role="alert">{error}</p>}
  </>
}
