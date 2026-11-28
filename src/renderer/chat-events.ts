import { EventType, type AGUIEvent } from '@ag-ui/core'
import { isRecord, isSurface } from '../shared/ipc'
import type { ChatReply } from './components/checklist'

export function applyChatEvent(reply: ChatReply, event: AGUIEvent): ChatReply {
  switch (event.type) {
    case EventType.TEXT_MESSAGE_START:
      if (event.role !== 'assistant') return reply
      const status = reply.status === 'awaiting_input' ? reply.status : 'replying'
      const text = reply.messageId && reply.messageId !== event.messageId && reply.text ? reply.text + '\n\n' : reply.text
      return { ...reply, messageId: event.messageId, status, text }
    case EventType.TEXT_MESSAGE_CONTENT:
      if (reply.messageId !== event.messageId) return reply
      return { ...reply, text: reply.text + event.delta }
    case EventType.REASONING_MESSAGE_CONTENT: {
      const text = reply.reasoning?.messageId === event.messageId ? reply.reasoning.text : ''
      return { ...reply, reasoning: { messageId: event.messageId, text: (text + event.delta).slice(0, 1000) } }
    }
    case EventType.TOOL_CALL_START:
      return { ...reply, status: reply.status === 'awaiting_input' ? reply.status : 'tools', tools: { ...reply.tools, [event.toolCallId]: event.toolCallName } }
    case EventType.TOOL_CALL_RESULT: {
      const tools = { ...reply.tools }
      delete tools[event.toolCallId]
      const runningTools = Object.keys(tools).length > 0
      const status = reply.status === 'awaiting_input' ? reply.status : runningTools ? 'tools' : 'working'
      return { ...reply, tools, status, reasoning: runningTools ? reply.reasoning : undefined }
    }
    case EventType.STATE_SNAPSHOT:
      if (!isRecord(event.snapshot)) return reply
      if (event.snapshot.phase === 'awaiting_input') return { ...reply, status: 'awaiting_input' }
      if (event.snapshot.phase === 'queued') return { ...reply, status: 'queued' }
      if (event.snapshot.phase === 'running') {
        return { ...reply, status: Object.keys(reply.tools ?? {}).length ? 'tools' : 'working' }
      }
      return reply
    case EventType.CUSTOM:
      if (event.name === 'openassistant.a2ui') return { ...reply, a2ui: event.value }
      if (event.name === 'openassistant.checklist' && isSurface(event.value)) {
        return { ...reply, surface: event.value, preview: true }
      }
      return reply
    case EventType.RUN_FINISHED:
      return event.outcome?.type === 'cancelled'
        ? { text: reply.text, cancelled: true }
        : { ...reply, status: undefined }
    case EventType.RUN_ERROR:
      return { text: event.message, error: true }
    default:
      return reply
  }
}
