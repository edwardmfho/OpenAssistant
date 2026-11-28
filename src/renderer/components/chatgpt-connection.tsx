import { useEffect, useState } from 'react'
import type { ChatGPTAction, ChatGPTStatus } from '../../shared/ipc'
import { Button } from './design'

const statusText: Record<ChatGPTStatus, string> = {
  disconnected: 'Connect your ChatGPT account to use your plan for eligible requests.',
  pending: 'Complete sign-in and approve plan usage in your browser.',
  connected: 'Your ChatGPT plan is connected.',
  declined: 'You signed in. Approve plan usage to use ChatGPT models here.',
  failed: 'Sign-in failed or expired. Try again.',
}

export function ChatGPTConnection({ usePlan, usingPlan }: { usePlan: () => void; usingPlan: boolean }) {
  const [status, setStatus] = useState<ChatGPTStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (status !== undefined && status !== 'pending') return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      try {
        const reply = await window.desktop.chatGPTConnection('status')
        if (!active) return
        if (!reply.ok) throw new Error(reply.message)
        setStatus(reply.value)
        if (reply.value === 'pending') timer = setTimeout(check, 1000)
      } catch {
        if (active) setStatus('failed')
      }
    }
    void check()
    return () => { active = false; clearTimeout(timer) }
  }, [status])

  async function run(action: ChatGPTAction) {
    setBusy(true)
    setError('')
    try {
      const reply = await window.desktop.chatGPTConnection(action)
      if (!reply.ok) throw new Error(reply.message)
      setStatus(reply.value)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'ChatGPT connection could not be updated.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="card">
    <h3>ChatGPT plan</h3>
    <p role="status">{status === 'connected' && usingPlan ? 'Using ChatGPT plan' : status ? statusText[status] : 'Checking connection…'}</p>
    <div className="row">
      {status === 'pending'
        ? <Button disabled={busy} onClick={() => void run('cancel')}>Cancel sign-in</Button>
        : <Button disabled={busy || status === undefined} onClick={() => void run('start')}>
          {status === 'connected' ? 'Sign in again' : 'Continue with ChatGPT'}
        </Button>}
      {status === 'connected' && <>
        {!usingPlan && <Button disabled={busy} onClick={usePlan}>Use for chat</Button>}
        <Button disabled={busy} onClick={() => void run('usage')}>Manage usage</Button>
      </>}
      {(status === 'connected' || status === 'declined' || status === 'failed') &&
        <Button disabled={busy} onClick={() => void run('disconnect')}>Disconnect</Button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}
