import { CommonSchemas } from '@a2ui/web_core/v1_0'
import { z } from 'zod'

export const catalogId = 'https://openassistant.local/a2ui/chat/v1'
const label = z.string().min(1).max(80)
const answerPath = z.object({ '@path': z.literal('/answer') }).strict()
const action = z.object({
  event: z.object({
    name: z.literal('submitAnswer'),
    context: z.object({ answer: answerPath }).strict(),
  }).strict(),
}).strict()

const rows = z.array(z.object({ label, value: label }).strict()).max(8)

export const components = {
  Card: { name: 'Card', schema: z.object({ title: label, children: CommonSchemas.ChildList }).strict() },
  Table: { name: 'Table', schema: z.object({ rows }).strict() },
  TextField: { name: 'TextField', schema: z.object({ label, value: CommonSchemas.DynamicString }).strict() },
  Button: { name: 'Button', schema: z.object({ label, action: CommonSchemas.Action }).strict() },
}

// Limit the wire subset before the official processor resolves bindings or renders a graph.
const id = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
const surfaceId = z.string().uuid()
const component = z.discriminatedUnion('component', [
  z.object({ id, component: z.literal('Card'), title: label, children: z.array(id).max(8) }).strict(),
  z.object({ id, component: z.literal('Table'), rows }).strict(),
  z.object({ id, component: z.literal('TextField'), label, value: answerPath }).strict(),
  z.object({ id, component: z.literal('Button'), label, action }).strict(),
])
const version = z.literal('1.0')
const messages = z.tuple([
  z.object({ version, createSurface: z.object({ surfaceId, catalogId: z.literal(catalogId) }).strict() }).strict(),
  z.object({ version, updateComponents: z.object({ surfaceId, components: z.array(component).max(16) }).strict() }).strict(),
  z.object({ version, updateDataModel: z.object({ surfaceId, path: z.literal('/answer'), value: z.string().max(80) }).strict() }).strict(),
])

export function parseSurface(value: unknown, runId: string) {
  const parsed = messages.safeParse(value)
  if (!parsed.success) return
  const [create, update, data] = parsed.data
  if ([create.createSurface, update.updateComponents, data.updateDataModel].every(message => message.surfaceId === runId)) {
    return parsed.data
  }
}
