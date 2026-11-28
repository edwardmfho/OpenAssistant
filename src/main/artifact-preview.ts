import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { WebContentsView, session } from 'electron'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const previews = new Map<string, { body: Uint8Array<ArrayBuffer>; contentType: string }>()
const contentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"

function previewSession() {
  const isolated = session.fromPartition('artifact-preview')
  if (!isolated.protocol.isProtocolHandled('app')) {
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.protocol.handle('app', request => {
      const preview = previews.get(request.url)
      if (request.method !== 'GET' || !preview) return new Response(null, { status: 404 })
      const headers = new Headers({
        'Content-Type': preview.contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      })
      if (preview.contentType.startsWith('text/html')) headers.set('Content-Security-Policy', contentSecurityPolicy)
      return new Response(preview.body, { headers })
    })
  }
  return isolated
}

function renderMarkdown(source: string): string {
  const content = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], skipHtml: true }, source))
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Markdown preview</title>
<style>
  body { margin: 2.5rem auto; padding: 0 1.5rem; max-width: 48rem; font: 16px/1.6 system-ui, sans-serif; color: #222; background: #fbfaf7; overflow-wrap: anywhere; }
  pre { overflow: auto; padding: 1rem; background: #eeebe5; }
  blockquote { margin-left: 0; padding-left: 1rem; border-left: 3px solid #c6c1b7; }
  table { border-collapse: collapse; }
  th, td { padding: .35rem .65rem; border: 1px solid #c6c1b7; }
  img { max-width: 100%; }
</style><main>${content}</main></html>`
}

export async function createArtifactPreview(name: string, path: string) {
  const file = await readFile(path)
  const isPdf = name.endsWith('.pdf')
  const body = name.endsWith('.md') ? new TextEncoder().encode(renderMarkdown(file.toString('utf8'))) : file
  const isolated = previewSession()
  const url = `app://artifact/${randomUUID()}/${encodeURIComponent(name)}`
  const preview = new WebContentsView({
    webPreferences: {
      session: isolated,
      plugins: isPdf,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
    },
  })
  previews.set(url, { body, contentType: isPdf ? 'application/pdf' : 'text/html; charset=utf-8' })
  preview.webContents.once('destroyed', () => { previews.delete(url) })
  preview.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  preview.webContents.on('will-navigate', event => event.preventDefault())
  preview.webContents.on('will-redirect', event => event.preventDefault())
  try {
    await preview.webContents.loadURL(url)
    return preview
  } catch (error) {
    if (!preview.webContents.isDestroyed()) preview.webContents.close()
    throw error
  }
}
