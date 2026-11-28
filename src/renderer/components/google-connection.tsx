import { useEffect, useState } from 'react'
import type { GoogleAction, GoogleStatus } from '../../shared/ipc'
import { Button } from './design'

const descriptions: Record<GoogleStatus, string> = {
  disconnected: 'Connect Gmail and create files in Google Docs, Sheets, and Slides.',
  pending: 'Finish signing in and grant access in your browser.',
  connected: 'Google Workspace is connected.',
  failed: 'Google sign-in failed or expired. Check your OAuth client and granted permissions, then try again.',
  reauthorize: 'Google access expired or was revoked. Disconnect and connect again.',
}

export function GoogleConnection() {
  const [status, setStatus] = useState<GoogleStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      try {
        const reply = await window.desktop.googleConnection('status')
        if (!reply.ok) throw new Error(reply.message)
        if (!active) return
        setStatus(reply.value)
        timer = setTimeout(check, reply.value === 'pending' ? 1000 : 5000)
      } catch (failure) {
        if (!active) return
        setError(failure instanceof Error ? failure.message : 'Could not check Google Workspace.')
        timer = setTimeout(check, 5000)
      }
    }
    if (!busy) void check()
    return () => { active = false; clearTimeout(timer) }
  }, [busy])

  async function update(action: GoogleAction) {
    setBusy(true)
    setError('')
    try {
      const reply = await window.desktop.googleConnection(action)
      if (!reply.ok) throw new Error(reply.message)
      setStatus(reply.value)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update Google Workspace.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="card">
    <h3>Google Workspace</h3>
    <p role="status">{status ? descriptions[status] : 'Checking connection…'}</p>
    {(status === 'disconnected' || status === 'failed') && <>
      <Button disabled={busy} onClick={() => void update('start')}>Connect Google Workspace</Button>
    </>}
    {status === 'pending' && <Button disabled={busy} onClick={() => void update('cancel')}>Cancel sign-in</Button>}
    {(status === 'connected' || status === 'reauthorize') &&
      <Button disabled={busy} onClick={() => void update('disconnect')}>Disconnect Google Workspace</Button>}
    {error && <p role="alert">{error}</p>}
  </div>
}
