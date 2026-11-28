import { applyChatEvent } from './chat-events'
import octopusLogo from './octopus-logo.png'
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, ChevronDown, Command, Ellipsis, House, Layers, Moon, MessageCircle, Search, Settings as Gear } from 'lucide-react'
import type { ChatReply } from './components/checklist'
import { Conversation } from './components/conversation'
import { Button, Modal, Toggle } from './components/design'
import { FirstRun } from './components/first-run'
import { loadChatExtensions } from './components/chat-extensions'
import { Settings } from './components/settings'
import { initials, Setup, type Build, type BuildProps } from './components/setup'
import { Feed, Spaces, SearchSpaces } from './components/workspace'
import type { ChatHistoryPage, FeedSnapshot, ModelSettings, UiSurface } from '../shared/ipc'
import { loadModelSettings, saveModelSettings } from './model-settings'
import { loadConversationIndex, saveConversationIndex, type PendingMove } from './conversation-index'
import { defaultWorkspace, loadWorkspaces, saveWorkspaces, type Workspace, type WorkspaceRegistry } from './workspace-registry'
import '@fontsource-variable/geist'
import './styles.css'

type ChatTurn = { id: string; message: string }

type Page = 'conversation' | 'feed' | 'spaces' | 'search' | 'settings'
const mainChat = -1
const convertTitle = 'Convert to space'
const emptyMessages: string[] = []
const navigation = [
  { page: 'search', label: 'Search spaces', icon: Search, key: '⌘ K' },
  { page: 'feed', label: 'Feed', icon: House },
  { page: 'spaces', label: 'Spaces', icon: Layers },
] as const

type SavedTurn = ChatHistoryPage['turns'][number]

async function readConversation(conversation: string): Promise<SavedTurn[]> {
  const turns: SavedTurn[] = []
  let offset: number | null = 0
  while (offset !== null) {
    const page: Awaited<ReturnType<typeof window.desktop.chatHistory>> =
      await window.desktop.chatHistory(conversation, offset)
    if (!page.ok) throw new Error(page.message)
    turns.push(...page.value.turns)
    offset = page.value.next_offset
  }
  return turns
}

function App() {
  const [registry, setRegistry] = useState(loadWorkspaces)
  const [dark, setDark] = useState(false)
  const [accentSelected, setAccentSelected] = useState(false)
  const [build, setBuild] = useState<Build>({ name: '', role: '', workspace: '', agent: 'OpenAssistant', quest: '', agentClass: 'Sage', color: '#70866F', photo: '' })
  function updateBuild(patch: Partial<Build>) {
    if (patch.color) setAccentSelected(true)
    setBuild(current => ({ ...current, ...patch }))
  }
  const buildProps = { build, update: updateBuild }

  function updateWorkspaces(next: WorkspaceRegistry) {
    saveWorkspaces(next)
    setRegistry(next)
  }

  const workspace = registry.workspaces.find(({ id }) => id === registry.activeId)!
  return <WorkspaceApp key={workspace.id} workspace={workspace} registry={registry} updateWorkspaces={updateWorkspaces} buildProps={buildProps} dark={dark} setDark={setDark} accentSelected={accentSelected} />
}

function WorkspaceApp({ workspace, registry, updateWorkspaces, buildProps, dark, setDark, accentSelected }: {
  workspace: Workspace
  registry: WorkspaceRegistry
  updateWorkspaces: (next: WorkspaceRegistry) => void
  buildProps: BuildProps
  dark: boolean
  setDark: (value: boolean) => void
  accentSelected: boolean
}) {
  const { build } = buildProps
  const [page, setPage] = useState<Page>('conversation')
  const [thread, setThread] = useState(mainChat)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [index] = useState(() => loadConversationIndex(workspace.id))
  const [modelSetup] = useState(loadModelSettings)
  const [firstRun, setFirstRun] = useState(() => modelSetup.onboardingPending ||
    (workspace.id === defaultWorkspace.id && !modelSetup.saved && Object.keys(index.ids).length === 0 && index.spaces.length === 0))
  const [spaces, setSpaces] = useState(index.spaces)
  const [turns, setTurns] = useState<Record<number, ChatTurn[]>>({})
  const messages = Object.fromEntries(Object.entries(turns).map(([index, entries]) =>
    [index, entries.map(({ message }) => message)]))
  const [models, setModels] = useState(modelSetup.models)
  const conversationIds = useRef(index.ids)
  const historyLoads = useRef(new Map<string, Promise<void>>())
  const [replies, setReplies] = useState<Record<string, ChatReply>>({})
  const [section, setSection] = useState(1)
  const [step, setStep] = useState<number | null>(null)
  const [modal, setModal] = useState(index.pending ? convertTitle : '')
  const pendingMove = useRef(index.pending)
  const [pendingConversion, setPendingConversion] = useState(index.pending)
  const moving = useRef(false)
  const activeSends = useRef(0)
  const activeWorkspaceSends = useRef(0)
  const [workspaceName, setWorkspaceName] = useState('')
  const [workspaceError, setWorkspaceError] = useState('')
  const [choosingDocument, setChoosingDocument] = useState(false)

  const [feedEdition, setFeedEdition] = useState<FeedSnapshot>()
  const [feedError, setFeedError] = useState<string>()
  const feedOpen = page === 'feed'
  const mainConversation = conversationIds.current[mainChat] ?? null
  const mainCompletedTurns = (turns[mainChat] ?? []).filter(({ id }) =>
    replies[id] && !replies[id].error && !replies[id].cancelled && !replies[id].runId,
  ).length

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    async function refresh() {
      let delay = 5 * 60_000
      try {
        const reply = await window.desktop.refreshFeed(workspace.id, mainConversation, models.chatModel)
        if (disposed) return
        if (!reply.ok) {
          setFeedError(reply.message)
        } else {
          setFeedEdition(reply.value)
          setFeedError(undefined)
          if (reply.value.status === 'updating') delay = 3_000
        }
      } catch {
        if (!disposed) setFeedError('The feed service is unavailable.')
      }
      if (!disposed) timer = window.setTimeout(refresh, delay)
    }

    void refresh()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [workspace.id, mainConversation, mainCompletedTurns, models.chatModel, feedOpen])

  function selectWorkspace(id: string, workspaces = registry.workspaces) {
    if (activeWorkspaceSends.current || choosingDocument) {
      setWorkspaceError('Wait for the current chat or attachment to finish before switching workspaces.')
      return
    }
    try {
      updateWorkspaces({ activeId: id, workspaces })
    } catch {
      setWorkspaceError('Could not save your workspaces.')
    }
  }

  function openThread(index: number) {
    setThread(index)
    setPage('conversation')
  }

  function openSettings(index: number) {
    setSection(index)
    setPage('settings')
  }

  function updateModels(next: ModelSettings) {
    saveModelSettings(next)
    setModels(next)
  }

  async function finishFirstRun(next: ModelSettings, persona: string) {
    const reply = await window.desktop.savePersona(persona)
    if (!reply.ok) throw new Error(reply.message)
    updateModels(next)
    setFirstRun(false)
  }

  const loadHistory = useCallback((conversation: string) => {
    const existing = historyLoads.current.get(conversation)
    if (existing) return existing
    const load = async () => {
      const savedTurns: ChatTurn[] = []
      const savedReplies: Record<string, ChatReply> = {}
      for (const turn of await readConversation(conversation)) {
        const id = crypto.randomUUID()
        savedTurns.push({ id, message: turn.message })
        savedReplies[id] = { text: turn.reply, intermediate: turn.intermediate, surface: turn.surface, files: turn.files }
      }
      const destination = Object.entries(conversationIds.current).find(([, id]) => id === conversation)
      if (destination && savedTurns.length) {
        const thread = Number(destination[0])
        setTurns(current => ({ ...current, [thread]: [...savedTurns, ...(current[thread] ?? [])] }))
        setReplies(current => ({ ...current, ...savedReplies }))
      }
    }
    const pending = load().catch(error => {
      historyLoads.current.delete(conversation)
      throw error
    })
    historyLoads.current.set(conversation, pending)
    return pending
  }, [])

  useEffect(() => {
    const conversation = conversationIds.current[thread]
    if (conversation) void loadHistory(conversation).catch(() => {})
  }, [thread, loadHistory])

  async function createSpace(title: string, selected: number[], saved: SavedTurn[]) {
    if (moving.current) return
    if (activeSends.current || choosingDocument) throw new Error('Wait for Main chat to finish before creating a space.')
    moving.current = true
    try {
      const source = conversationIds.current[mainChat]
      const space = {
        title,
        type: 'Conversation',
        description: saved[selected[0]]?.message ?? '',
        date: new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        agents: 0,
        artifacts: selected.reduce((total, i) => total + (saved[i]?.files?.length ?? 0), 0),
      }
      let pending = pendingMove.current
      if (!pending && selected.length && source) {
        pending = { space, request: { source, destination: crypto.randomUUID(), selected, count: saved.length } }
        saveConversationIndex({ spaces, ids: conversationIds.current, pending }, workspace.id)
        pendingMove.current = pending
        setPendingConversion(pending)
      }

      const destinationIndex = spaces.length
      const nextSpaces = [...spaces, pending?.space ?? space]
      const ids = { ...conversationIds.current }
      if (pending) {
        const { request } = pending
        const result = await window.desktop.moveChat(request)
        if (!result.ok) throw new Error(result.message)
        if (!result.value) {
          saveConversationIndex({ spaces, ids }, workspace.id)
          pendingMove.current = undefined
          setPendingConversion(undefined)
          throw new Error('Main chat changed. Close and reopen the picker to refresh the messages.')
        }
        ids[destinationIndex] = request.destination
        if (request.selected.length === request.count) delete ids[mainChat]
      }

      saveConversationIndex({ spaces: nextSpaces, ids }, workspace.id)
      pendingMove.current = undefined
      setPendingConversion(undefined)
      conversationIds.current = ids
      setSpaces(nextSpaces)
      if (pending) {
        const source = pending.request.source
        await historyLoads.current.get(source)?.catch(() => {})
        historyLoads.current.delete(source)
        const previous = turns[mainChat] ?? []
        const retained = ids[mainChat] ? previous.filter(({ id }) => replies[id]?.error || replies[id]?.cancelled) : []
        const retainedIds = new Set(retained.map(({ id }) => id))
        setTurns(current => ({ ...current, [mainChat]: retained }))
        setReplies(current => {
          const next = { ...current }
          for (const { id } of previous) {
            if (!retainedIds.has(id)) delete next[id]
          }
          return next
        })
        if (ids[mainChat]) void loadHistory(source).catch(() => {})
      }
      setModal('')
      openThread(destinationIndex)
    } finally {
      moving.current = false
    }
  }

  function getConversationId() {
    const existing = conversationIds.current[thread]
    if (existing) return existing
    const conversation = crypto.randomUUID()
    conversationIds.current[thread] = conversation
    historyLoads.current.set(conversation, Promise.resolve())
    saveConversationIndex({ spaces, ids: conversationIds.current }, workspace.id)
    return conversation
  }

  async function addDocument() {
    if (choosingDocument || (thread === mainChat && (pendingMove.current || moving.current))) return
    setChoosingDocument(true)
    try {
      const reply = await window.desktop.addDocument(getConversationId())
      if (!reply.ok) throw new Error(reply.message)
    } finally {
      setChoosingDocument(false)
    }
  }

  useEffect(() => window.desktop.onChatEvent((id, event) => {
    setReplies(current => {
      const reply = current[id]
      if (!reply?.runId) return current
      return { ...current, [id]: applyChatEvent(reply, event) }
    })
  }), [])

  function saveSurface(turnIndex: number, surface: UiSurface) {
    const turn = turns[thread]?.[turnIndex]
    if (!turn) return
    setReplies(current => ({ ...current, [turn.id]: { ...current[turn.id], surface } }))
  }

  async function sendMessage(message: string) {
    if (thread === mainChat && (pendingMove.current || moving.current)) return
    activeWorkspaceSends.current++
    if (thread === mainChat) activeSends.current++
    const id = crypto.randomUUID()
    setTurns(current => ({ ...current, [thread]: [...(current[thread] ?? []), { id, message }] }))
    try {
      const conversation = getConversationId()
      await loadHistory(conversation)
      setReplies(current => ({ ...current, [id]: { text: '', status: 'working', runId: id } }))
      const profile = [build.name.trim() && `The user's name is ${build.name.trim()}.`, build.role && `Their role is ${build.role}.`]
        .filter(Boolean).join(' ')
      const prompt = profile ? `${message}\n\n[User profile: ${profile}]` : message
      const reply = await window.desktop.sendChat({ message: prompt, conversation, models, turnId: id, extensions: loadChatExtensions() })
      setReplies(current => ({
        ...current,
        [id]: reply.ok
          ? reply.value.cancelled
            ? { text: current[id]?.text ?? '', cancelled: true }
            : { text: reply.value.message, intermediate: reply.value.intermediate, surface: reply.value.surface, files: reply.value.files }
          : { text: reply.message, error: true },
      }))
    } catch {
      setReplies(current => ({ ...current, [id]: { text: 'The chat service is unavailable.', error: true } }))
    } finally {
      activeWorkspaceSends.current--
      if (thread === mainChat) activeSends.current--
    }
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (firstRun || moving.current || pendingMove.current) return
      if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.repeat) return
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setStep(null)
        setModal('')
        setPage('search')
      }
      if (event.code === 'Space') {
        event.preventDefault()
        setModal('Go anywhere')
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [firstRun])

  const recentSpaces = spaces.map(({ title }, index) => ({ title, index }))
  const recent = recentSpaces.reverse().slice(0, 5)

  const actions = [
    ['Your feed', 'Workspace overview', () => setPage('feed')],
    ['Main chat', 'Open the workspace conversation', () => openThread(mainChat)],
    ['Your spaces', 'Browse past runs and artifacts', () => setPage('spaces')],
    ['Search spaces', 'Find a space, artifact, or message', () => setPage('search')],
    ['Manage connected tools', '', () => openSettings(2)],
    ['Character setup', '', () => setStep(0)],
    ...spaces.map(({ title, type }, i) => [title, type, () => openThread(i)] as const),
  ] as const

  const sidebarOpen = page !== 'conversation' || navigationOpen

  if (firstRun) return <div className="app">
    <FirstRun models={models} resumePersona={modelSetup.onboardingPending} onFinish={finishFirstRun} />
  </div>

  return <div className="app" data-dark={dark} data-accent={accentSelected} style={{ '--banner': build.color } as React.CSSProperties}>
    {step !== null ? <Setup {...buildProps} step={step} onStep={setStep} onExit={() => setStep(null)} /> : <>
      <div className="sidebar-frame" data-open={sidebarOpen}>
        <aside id="workspace-navigation" className="sidebar" inert={!sidebarOpen}>
          <Button className="brand row" aria-label="OpenAssistant workspace menu" onClick={() => { setWorkspaceError(''); setModal('Workspace') }}><img className="logo" src={octopusLogo} alt="" /><span><strong>OpenAssistant</strong><small>{workspace.name}</small></span><ChevronDown className="trailing" /></Button>
          <Button className="chat-link nav-item row" aria-label="Main chat" aria-current={page === 'conversation' && thread === mainChat ? 'page' : undefined} onClick={() => openThread(mainChat)}><MessageCircle /> Main chat</Button>
          <nav aria-label="Workspace">
            {navigation.map(({ page: target, label, icon: Icon, ...shortcut }) => <Button key={target} className="nav-item row" aria-current={page === target ? 'page' : undefined} onClick={() => setPage(target)}><Icon />{label}{'key' in shortcut && <kbd>{shortcut.key}</kbd>}</Button>)}
            <Button className="nav-item row" onClick={() => setModal('Go anywhere')}><Command /> Quick switch <kbd>⌘ Space</kbd></Button>
          </nav>
          {recent.length > 0 && <div className="eyebrow">Recent</div>}
          <nav aria-label="Recent spaces">{recent.map(({ title, index: i }) => <Button className="recent nav-item" key={i} aria-current={page === 'conversation' && thread === i ? 'page' : undefined} onClick={() => openThread(i)}>{title}</Button>)}</nav>
          <div className="sidebar-footer">
            <Button className="nav-item row" aria-current={page === 'settings' ? 'page' : undefined} onClick={() => openSettings(1)}><Gear /> Settings</Button>
            <div className="theme-control row"><Moon /> Dark appearance <Toggle label="Dark appearance" checked={dark} onChange={setDark} /></div>
            <Button className="profile row" aria-label="Profile settings" onClick={() => openSettings(0)}><span className="avatar">{build.photo ? <img src={build.photo} alt="" /> : initials(build.name)}</span><span><strong>{build.name || 'Profile'}</strong><small>Personal workspace</small></span><Ellipsis className="trailing" /></Button>
          </div>
        </aside>
      </div>
      <main className="workspace">
        {page === 'conversation' ? <Conversation previewObscured={!!modal} workspaceName={workspace.name} navigationOpen={navigationOpen} toggleNavigation={() => setNavigationOpen(open => !open)} key={thread} space={spaces[thread]} onConvert={thread === mainChat ? () => setModal(convertTitle) : undefined} onAddDocument={addDocument} choosingDocument={choosingDocument} messages={messages[thread] ?? emptyMessages} replies={(turns[thread] ?? []).map(({ id }) => replies[id])} model={models.chatModel || 'Offline demo'} onModelSettings={() => openSettings(1)} onSend={sendMessage} conversationId={conversationIds.current[thread]} onSurfaceSaved={saveSurface} /> : <>
          <div className="topbar spread"><span>{workspace.name}&nbsp; / &nbsp;{{ feed: 'Feed', spaces: 'Spaces', search: 'Search', settings: 'Settings' }[page]}</span></div>
          {page === 'feed' && <Feed edition={feedEdition} error={feedError} openModelSettings={() => openSettings(1)} />}
          {page === 'spaces' && <Spaces spaces={spaces} openThread={openThread} />}
          {page === 'search' && <SearchSpaces spaces={spaces} openThread={openThread} messages={messages} />}
          {page === 'settings' && <Settings section={section} onSection={setSection} buildProps={buildProps} dark={dark} setDark={setDark} models={models} onSaveModels={updateModels} />}
        </>}
      </main>
    </>}
    {modal && <Modal title={modal} description={modal === 'Go anywhere' ? 'Jump to a screen, space, or action.' : undefined} onClose={() => { if (!moving.current && !pendingMove.current) setModal('') }}>
      {modal === convertTitle ? <ConvertChat conversation={conversationIds.current[mainChat]} pending={pendingConversion} onCancel={() => { if (!pendingMove.current) setModal('') }} onCreate={createSpace} /> : modal === 'Go anywhere' ? <QuickSwitch actions={actions} onChoose={action => { setStep(null); setModal(''); action() }} /> : modal === 'Workspace' ? <div className="modal-actions">
        {registry.workspaces.map(({ id, name }) => <Button key={id} className="nav-item" aria-current={id === workspace.id ? 'true' : undefined} onClick={() => id === workspace.id ? setModal('') : selectWorkspace(id)}>{name}</Button>)}
        <Button className="nav-item" onClick={() => { setWorkspaceName(''); setWorkspaceError(''); setModal('Create workspace') }}>New workspace</Button>
        {workspaceError && <p role="alert">{workspaceError}</p>}
        <Button className="nav-item" onClick={() => { setModal(''); setStep(0) }}>Character setup</Button>
        <Button className="nav-item" onClick={() => { setModal(''); openSettings(1) }}>Workspace settings</Button>
      </div> : modal === 'Create workspace' ? <form className="convert-chat" onSubmit={event => {
        event.preventDefault()
        const name = workspaceName.trim()
        if (!name) return
        if (registry.workspaces.some(item => item.name.toLowerCase() === name.toLowerCase())) {
          setWorkspaceError('A workspace with that name already exists.')
          return
        }
        const id = crypto.randomUUID()
        selectWorkspace(id, [...registry.workspaces, { id, name }])
      }}>
        <label className="field">Workspace name<input autoFocus required value={workspaceName} onChange={event => { setWorkspaceName(event.target.value); setWorkspaceError('') }} /></label>
        {workspaceError && <p role="alert">{workspaceError}</p>}
        <div className="row convert-actions">
          <Button type="button" className="outline" onClick={() => { setWorkspaceError(''); setModal('Workspace') }}>Cancel</Button>
          <Button type="submit" className="primary" disabled={!workspaceName.trim()}>Create workspace</Button>
        </div>
      </form> : null}
    </Modal>}
  </div>
}

function ConvertChat({ conversation, pending, onCancel, onCreate }: {
  conversation?: string
  pending?: PendingMove
  onCancel: () => void
  onCreate: (name: string, selected: number[], turns: SavedTurn[]) => Promise<void>
}) {
  const [saved, setSaved] = useState<SavedTurn[]>([])
  const [name, setName] = useState(pending?.space.title ?? '')
  const [selected, setSelected] = useState<number[]>([])
  const [loading, setLoading] = useState(Boolean(conversation && !pending))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!conversation || pending) return
    let active = true
    setLoading(true)
    void readConversation(conversation).then(turns => {
      if (!active) return
      setSaved(turns)
      setSelected(turns.map((_, i) => i))
      setName(current => current || (turns[0]?.message.slice(0, 60) ?? ''))
    }, () => {
      if (active) setError('Could not load the messages. Close and reopen the picker to try again.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [conversation, pending])

  async function submit() {
    setBusy(true)
    setError('')
    try {
      await onCreate(name.trim(), [...selected].sort((a, b) => a - b), saved)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not create the space.')
    } finally {
      setBusy(false)
    }
  }

  const allSelected = selected.length === saved.length
  return <form className="convert-chat" onSubmit={event => {
    event.preventDefault()
    if (!busy && !loading && name.trim()) void submit()
  }}>
    {pending ? <p>Finish moving the selected messages to {pending.space.title}.</p> :
      <label className="field">Space name<input autoFocus value={name} onChange={event => setName(event.target.value)} required disabled={busy} /></label>}
    {loading && <p role="status">Loading messages…</p>}
    {!pending && saved.length > 0 && <fieldset className="convert-messages" disabled={busy}>
      <legend>Messages to move</legend>
      <p>Each selection includes its reply. Unselected messages stay in Main chat.</p>
      <div className="spread">
        <small aria-live="polite">{selected.length} of {saved.length} selected</small>
        <Button type="button" className="outline" onClick={() => setSelected(allSelected ? [] : saved.map((_, i) => i))}>{allSelected ? 'Clear selection' : 'Select all'}</Button>
      </div>
      <div className="convert-list">{saved.map(({ message, reply }, i) =>
        <label className="summary row" key={i}>
          <input type="checkbox" checked={selected.includes(i)} onChange={event => {
            const checked = event.target.checked
            setSelected(current => checked ? [...current, i] : current.filter(item => item !== i))
          }} />
          <span><strong>{message}</strong><small>{reply}</small></span>
        </label>
      )}</div>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    <div className="row convert-actions">
      {!pending && <Button type="button" className="outline" onClick={onCancel} disabled={busy}>Cancel</Button>}
      <Button type="submit" className="primary" disabled={!name.trim() || loading || busy}>{busy ? 'Creating…' : pending ? 'Finish move' : selected.length ? 'Create space and move messages' : 'Create empty space'}</Button>
    </div>
  </form>
}

type Action = readonly [string, string, () => void]

function QuickSwitch({ actions, onChoose }: { actions: readonly Action[]; onChoose: (action: () => void) => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const matches = actions.filter(([label, description]) => (label + ' ' + description).toLowerCase().includes(query.trim().toLowerCase()))
  return <div className="quick-switch">
    <div className="search-box row"><Search /><input autoFocus role="combobox" aria-label="Search screens, spaces, and actions" aria-expanded="true" aria-controls="quick-results" aria-activedescendant={matches.length ? 'quick-' + active : undefined} placeholder="Search screens, spaces, and actions…" value={query} onChange={event => { setQuery(event.target.value); setActive(0) }} onKeyDown={event => {
      if (!matches.length) return
      if (event.key === 'Enter') onChoose(matches[active][2])
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length
        setActive(next)
        document.getElementById('quick-' + next)?.scrollIntoView({ block: 'nearest' })
      }
    }} /><kbd>Esc</kbd></div>
    <div role="listbox" aria-label="Workspace destinations" id="quick-results">{matches.map(([label, description, action], i) => <Button id={'quick-' + i} role="option" aria-selected={active === i} className="quick-option row" key={i} onClick={() => onChoose(action)}><Activity /><span><strong>{label}</strong>{description && <small>{description}</small>}</span></Button>)}</div>
    {!matches.length && <p>No matching destinations.</p>}
    <small>↑ ↓ Navigate &nbsp; ↵ Open &nbsp; Esc Close</small>
  </div>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
