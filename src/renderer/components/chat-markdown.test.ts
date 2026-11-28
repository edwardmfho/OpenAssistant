import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { ChatMarkdown } from './chat-markdown'

test('renders Markdown structure and keeps embedded content inert', () => {
  const text = [
    '## Summary',
    '',
    '- **Ready**',
    '',
    '| Status |',
    '| --- |',
    '| Done |',
    '',
    '```',
    '<script>example</script>',
    '```',
    '',
    '[Source](https://example.com) [Unsafe](javascript:alert%281%29)',
    '',
    '![Image description](https://example.com/image.png)',
    '',
    '<iframe src="https://example.com"></iframe>',
  ].join('\n')
  const html = renderToStaticMarkup(createElement(ChatMarkdown, { text }))

  expect(html).toContain('<h2>Summary</h2>')
  expect(html).toContain('<li><strong>Ready</strong></li>')
  expect(html).toContain('<td>Done</td>')
  expect(html).toContain('<pre><code>&lt;script&gt;example&lt;/script&gt;')
  expect(html).toContain('<a href="https://example.com">Source</a> Unsafe')
  expect(html).toContain('Image description')
  expect(html).not.toMatch(/javascript:|<img|<iframe/)
})
