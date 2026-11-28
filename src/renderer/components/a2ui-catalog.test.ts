import { Catalog, MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core'
import { expect, it } from 'vitest'
import { catalogId, components, parseSurface } from '../a2ui-schema'

const chatCatalog = new Catalog(catalogId, '1.0', Object.values(components), [])

const runId = '7d73a672-65d9-4ee2-8693-b138eefa1f16'

function payload(components: unknown[], path = '/answer') {
  return [
    { version: '1.0', createSurface: { surfaceId: runId, catalogId } },
    { version: '1.0', updateComponents: { surfaceId: runId, components } },
    { version: '1.0', updateDataModel: { surfaceId: runId, path, value: '' } },
  ]
}

it('accepts catalog components through the official processor and rejects a cyclic tree', () => {
  const processor = new MessageProcessor([chatCatalog], undefined, { validationConfig: STRICT_VALIDATION })
  try {
    const valid = parseSurface(payload([
      { id: 'root', component: 'Card', title: 'Review', children: ['field'] },
      { id: 'field', component: 'TextField', label: 'Answer', value: { '@path': '/answer' } },
    ]), runId)
    expect(valid).toBeDefined()
    expect(processor.processMessagesWithErrors(valid)).toEqual([])
    expect(processor.getSurface(runId)).toBeDefined()
    const cycle = parseSurface(payload([{ id: 'root', component: 'Card', title: 'Review', children: ['root'] }]), runId)
    expect(cycle).toBeDefined()
    expect(processor.processMessagesWithErrors(cycle?.[1])).not.toEqual([])
  } finally {
    processor.dispose()
  }
})

it('rejects unregistered components, foreign surfaces, arbitrary bindings and data paths', () => {
  const field = { id: 'root', component: 'TextField', label: 'Answer', value: { '@path': '/answer' } }
  expect(parseSurface(payload([{ id: 'root', component: 'iframe', url: 'https://example.com/' }]), runId)).toBeUndefined()
  expect(parseSurface(payload([field]), 'another-run')).toBeUndefined()
  expect(parseSurface(payload([{ ...field, value: { '@call': 'remote' } }]), runId)).toBeUndefined()
  expect(parseSurface(payload([field], '/__proto__/answer'), runId)).toBeUndefined()
})
