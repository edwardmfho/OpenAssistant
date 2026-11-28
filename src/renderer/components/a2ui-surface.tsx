import { useEffect, useState } from 'react'
import { A2uiSurface, type ReactCatalogComponent } from '@a2ui/react'
import { MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core'
import { chatCatalog } from './a2ui-catalog'
import { parseSurface } from '../a2ui-schema'
import { isRunAction, type RunTarget } from '../../shared/ipc'

export function ChatSurface({ payload, conversation, runId }: RunTarget & { payload: unknown }) {
  const [surface, setSurface] = useState<ReturnType<MessageProcessor<ReactCatalogComponent>['getSurface']>>()
  const [feedback, setFeedback] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    let mounted = true
    let submitted = false
    const processor = new MessageProcessor<ReactCatalogComponent>([chatCatalog], async ({ surfaceId, sourceComponentId, name, context }) => {
      if (submitted || !mounted) return
      const target = { conversation, runId, action: { surfaceId, sourceComponentId, name, context } }
      if (!isRunAction(target)) {
        setFeedback('Enter an answer of up to 80 characters.')
        return
      }
      submitted = true
      setSubmitting(true)
      setFeedback('')
      try {
        const response = await window.desktop.chatAction(target)
        if (!response.ok) throw new Error(response.message)
      } catch (error) {
        submitted = false
        if (mounted) {
          setSubmitting(false)
          setFeedback(error instanceof Error ? error.message : 'Could not submit the form.')
        }
      }
    }, { version: 'v1.0', validationConfig: STRICT_VALIDATION })
    try {
      const messages = parseSurface(payload, runId)
      if (!messages || processor.processMessagesWithErrors(messages).length) {
        setFeedback('The agent sent an invalid form.')
      } else {
        setSurface(processor.getSurface(runId))
      }
    } catch {
      setFeedback('The agent sent an invalid form.')
    }
    return () => {
      mounted = false
      processor.dispose()
    }
  }, [payload, conversation, runId])

  return <>
    {surface && <fieldset className="a2ui-surface" disabled={submitting} aria-label="Agent form">
      <A2uiSurface surface={surface} />
    </fieldset>}
    {feedback && <p role="alert">{feedback}</p>}
  </>
}
