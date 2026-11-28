import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Layers, PanelLeft, Paperclip, X } from 'lucide-react'
import { Checklist, type ChatReply } from './checklist'
import type { GeneratedFile, UiSurface } from '../../shared/ipc'
import { Button, Heading } from './design'
import type { Space } from '../conversation-index'
import { ChatMarkdown } from './chat-markdown'

const ChatSurface = lazy(() => import('./a2ui-surface').then(module => ({ default: module.ChatSurface })))

function GeneratedFileActions({ file, conversation, onPreview }: { file: GeneratedFile; conversation: string; onPreview: () => void }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    setSaving(true)
    setError('')
    try {
      const reply = await window.desktop.saveGeneratedFile(conversation, file.id)
      if (!reply.ok) setError(reply.message)
    } catch {
      setError('Could not save the file.')
    } finally {
      setSaving(false)
    }
  }

  return <div>
    <div className="flex flex-wrap gap-2">
      <Button className="outline" onClick={onPreview}>Preview {file.name}</Button>
      <Button className="outline" disabled={saving} aria-label={`Save ${file.name}`} onClick={() => void save()}>Save</Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}

function ArtifactSidebar({ file, conversation, hidden, onClose }: {
  file: GeneratedFile; conversation: string; hidden: boolean; onClose: () => void
}) {
  const slot = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void window.desktop.previewGeneratedFile(conversation, file.id).then(reply => {
      if (!active) return
      if (reply.ok) setReady(true)
      else setError(reply.message)
    }).catch(() => {
      if (active) setError('Could not preview the file.')
    })
    return () => {
      active = false
      void window.desktop.closeArtifactPreview()
    }
  }, [conversation, file.id])

  useLayoutEffect(() => {
    const element = slot.current
    if (!ready || !element) return
    if (hidden) {
      void window.desktop.layoutArtifactPreview(null)
      return
    }
    function update() {
      if (!element) return
      const { x, y, width, height } = element.getBoundingClientRect()
      void window.desktop.layoutArtifactPreview({
        x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
      })
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    const conversationLayout = element.closest('.conversation')
    if (conversationLayout) observer.observe(conversationLayout)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [ready, hidden])

  return <aside className="artifact-sidebar" aria-label="Artifact preview">
    <div className="topbar spread artifact-sidebar-header">
      <strong title={file.name}>{file.name}</strong>
      <Button className="icon-button" onClick={onClose} aria-label="Close artifact preview"><X /></Button>
    </div>
    <div className="artifact-sidebar-content" ref={slot}>
      {error ? <p role="alert">{error}</p> : !ready && <p role="status">Loading preview…</p>}
    </div>
  </aside>
}

export function Conversation({ previewObscured, workspaceName, navigationOpen, toggleNavigation, space, onConvert, onAddDocument, choosingDocument, messages, replies, model, onModelSettings, onSend, conversationId, onSurfaceSaved }: { previewObscured: boolean; workspaceName: string; navigationOpen: boolean; toggleNavigation: () => void; space?: Space; onConvert?: () => void; onAddDocument: () => Promise<void>; choosingDocument: boolean; messages: string[]; replies: (ChatReply | undefined)[]; conversationId?: string; onSurfaceSaved: (index: number, surface: UiSurface) => void; model: string; onModelSettings: () => void; onSend: (message: string) => void }) {
  const [artifact, setArtifact] = useState<GeneratedFile | null>(null)
  const [documents, setDocuments] = useState<string[]>([])
  const [documentError, setDocumentError] = useState('')
  const [draft, setDraft] = useState('')
  const [cancelError, setCancelError] = useState('')

  useEffect(() => {
    if (!conversationId) {
      setDocuments([])
      return
    }
    if (choosingDocument) return
    let active = true
    async function loadDocuments(id: string) {
      const names: string[] = []
      let offset: number | null = 0
      while (active && offset !== null) {
        const reply = await window.desktop.listDocuments(id, offset)
        if (!reply.ok) throw new Error(reply.message)
        names.push(...reply.value.names)
        offset = reply.value.next_offset
      }
      if (active) setDocuments(names)
    }
    void loadDocuments(conversationId).catch(() => {
      if (active) setDocumentError('Could not load conversation attachments.')
    })
    return () => { active = false }
  }, [conversationId, choosingDocument])

  async function attach() {
    setDocumentError('')
    try {
      await onAddDocument()
    } catch (error) {
      setDocumentError(error instanceof Error ? error.message : 'Could not attach the file.')
    }
  }

  async function stop(runId: string) {
    if (!conversationId) return
    setCancelError('')
    try {
      const result = await window.desktop.cancelChat({ conversation: conversationId, runId })
      if (!result.ok) setCancelError(result.message)
    } catch {
      setCancelError('Could not stop the run.')
    }
  }
  const log = useRef<HTMLDivElement>(null)
  const turnCount = messages.length
  const latestReply = replies.at(-1)
  useEffect(() => {
    if (turnCount) log.current?.scrollIntoView({ block: 'end' })
  }, [turnCount, latestReply])
  const title = space?.title ?? 'Main chat'

  function send() {
    const message = draft.trim()
    if (!message || choosingDocument) return
    onSend(message)
    setDraft('')
  }

  return <div className="conversation">
    <div className="conversation-main">
      <div className="topbar"><div className="row"><Button className="icon-button" aria-label="Workspace navigation" aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={toggleNavigation}><PanelLeft /></Button><span>{workspaceName}&nbsp; / &nbsp;{title}</span></div></div>
      <div className="conversation-scroll">
        <Heading title={title} description={space?.description || 'Ask OpenAssistant a question or give your agent a goal.'} />
        <div role="log" ref={log}>{messages.map((message, i) => {
          const reply = replies[i]
          const runId = reply?.runId
          const status = reply?.status ?? (reply ? undefined : 'working')
          const thinking = Object.keys(reply?.tools ?? {}).length ? reply?.reasoning?.text.trim() : undefined
          return <div key={i}>
            <p className="bubble">{message}</p>
            {reply?.error ? <p role="alert">{reply.text}</p> : (reply?.intermediate || reply?.text) && <div className="chat-reply">
              <strong>OpenAssistant</strong>
              {reply.intermediate && <ChatMarkdown text={reply.intermediate} />}
              {reply.text && <ChatMarkdown text={reply.text} />}
            </div>}
            {reply?.cancelled && <p className="chat-status" role="status">Run cancelled.</p>}
            {status && <div className="row chat-status">
              <p role="status">{status === 'tools' ? 'Running tools…' : status === 'replying' ? 'Writing reply…'
                : status === 'awaiting_input' ? 'Waiting for your answer…' : status === 'queued' ? 'Queued…' : 'Working…'}</p>
              {runId && <Button className="outline" onClick={() => void stop(runId)}>Stop run</Button>}
            </div>}
            {status && thinking && <p className="chat-thinking">{thinking}</p>}
            {reply?.status === 'awaiting_input' && reply.a2ui !== undefined && reply.runId && conversationId &&
              <Suspense fallback={<p role="status">Loading form…</p>}>
                <ChatSurface payload={reply.a2ui} runId={reply.runId} conversation={conversationId} />
              </Suspense>}
            {conversationId && reply?.files?.map(file =>
              <GeneratedFileActions key={file.id} file={file} conversation={conversationId} onPreview={() => setArtifact(file)} />
            )}
            {reply?.surface && conversationId && <Checklist
              key={reply.surface.id} surface={reply.surface} preview={reply.preview} conversation={conversationId}
              onSaved={surface => onSurfaceSaved(i, surface)}
            />}
          </div>
        })}</div>
        {cancelError && <p role="alert">{cancelError}</p>}
      </div>
      <form className="composer" onSubmit={event => { event.preventDefault(); send() }}>
        <div className="composer-box">
          {documents.length > 0 && <ul className="conversation-attachments" aria-label="Conversation attachments">
            {documents.map((name, index) => <li key={index}><Paperclip aria-hidden="true" />{name}</li>)}
          </ul>}
          {documentError && <p role="alert">{documentError}</p>}
          <textarea aria-label="Message" maxLength={500} placeholder="Send a message…" value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() } }} />
          <div className="spread"><div className="row"><Button type="button" className="icon-button" aria-label="Add attachment" title="Add attachment" disabled={choosingDocument} onClick={() => void attach()}><Paperclip /></Button><Button type="button" className="soft model-button" title={model} onClick={onModelSettings}>{model}</Button></div><Button type="submit" className="primary icon-button" disabled={!draft.trim() || choosingDocument} aria-label="Send message"><ArrowUp /></Button></div>
        </div><div className="spread composer-footer"><small>Enter to run · Shift + Enter for a new line</small>{onConvert && <Button type="button" className="outline row" onClick={onConvert}><Layers /> Convert to space</Button>}</div>
      </form>
    </div>
    {artifact && conversationId && <ArtifactSidebar key={`${conversationId}:${artifact.id}`}
      file={artifact} conversation={conversationId} hidden={previewObscured} onClose={() => setArtifact(null)} />}
  </div>
}
