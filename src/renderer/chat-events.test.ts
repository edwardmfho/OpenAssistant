import { EventType } from '@ag-ui/core'
import { expect, it } from 'vitest'
import { applyChatEvent } from './chat-events'

it('collects reasoning separately from reply text and clears it after the tool finishes', () => {
  const thinking = applyChatEvent({ text: 'Reply' }, {
    type: EventType.REASONING_MESSAGE_CONTENT, messageId: 'thinking', delta: 'Check the ',
  })
  const continued = applyChatEvent(thinking, {
    type: EventType.REASONING_MESSAGE_CONTENT, messageId: 'thinking', delta: 'sources.',
  })
  const running = applyChatEvent(continued, {
    type: EventType.TOOL_CALL_START, toolCallId: 'tool', toolCallName: 'search',
  })
  expect(running).toMatchObject({ text: 'Reply', status: 'tools', reasoning: { text: 'Check the sources.' } })
  const finished = applyChatEvent(running, {
    type: EventType.TOOL_CALL_RESULT, toolCallId: 'tool', messageId: 'result', content: '',
  })
  expect(finished.reasoning).toBeUndefined()
})

it('routes deltas by message and keeps partial text on cancellation', () => {
  const started = applyChatEvent({ text: '', runId: 'run' }, {
    type: EventType.TEXT_MESSAGE_START, messageId: 'first', role: 'assistant',
  })
  expect(applyChatEvent(started, {
    type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'other', delta: 'unrelated',
  })).toBe(started)
  const text = applyChatEvent(started, {
    type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'first', delta: 'Checking…',
  })
  const waiting = applyChatEvent(text, { type: EventType.STATE_SNAPSHOT, snapshot: { phase: 'awaiting_input' } })
  expect(waiting.status).toBe('awaiting_input')
  expect(applyChatEvent(waiting, {
    type: EventType.RUN_FINISHED, threadId: 'thread', runId: 'run', outcome: { type: 'cancelled' },
  })).toEqual({ cancelled: true, text: 'Checking…' })
})
