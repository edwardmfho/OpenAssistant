import { useState } from 'react'
import { Layers, Search } from 'lucide-react'
import type { FeedSnapshot } from '../../shared/ipc'
import type { Space } from '../conversation-index'
import { Button, Filters, Heading } from './design'

interface SpaceListProps {
  spaces: Space[]
  openThread: (index: number) => void
}

export function Feed({ edition, error, openModelSettings }: {
  edition?: FeedSnapshot
  error?: string
  openModelSettings: () => void
}) {
  return <div className="page">
    <Heading title="Your feed" description="Daily updates on topics from Main chat." />
    {error && <p role="alert">{error}</p>}
    {!error && (!edition || edition.status === 'updating') && <p role="status">Preparing your daily feed…</p>}
    {edition?.status === 'no_chat' && <p>Start a conversation in Main chat to give your feed topics to follow.</p>}
    {edition?.status === 'offline' && <p>
      Choose an online model to get daily updates. <Button className="outline" onClick={openModelSettings}>Agent &amp; models</Button>
    </p>}
    {edition?.generated_at && <p><time dateTime={edition.generated_at}>
      {new Date(edition.generated_at).toLocaleDateString(undefined, { dateStyle: 'long' })}
    </time></p>}
    {edition?.status === 'ready' && edition.items.length === 0 && <p>No new updates found.</p>}
    {edition?.items.map(item => <article className="feed-item" key={JSON.stringify([item.url, item.title])}>
      <span className="eyebrow">{item.topic}</span>
      <h3>{item.title}</h3>
      <p>{item.summary}</p>
      <Button className="outline" onClick={() => { void window.desktop.openExternalLink(item.url) }}>
        Read source · {new URL(item.url).hostname}
      </Button>
    </article>)}
  </div>
}

export function Spaces({ spaces, openThread }: SpaceListProps) {
  const [oldestFirst, setOldestFirst] = useState(false)
  const [limit, setLimit] = useState(5)
  const rows = spaces.map((space, index) => ({ ...space, index }))
  const ordered = oldestFirst ? rows : rows.toReversed()
  if (!rows.length) return <div className="page">
    <Heading title="Your spaces" description="No spaces yet. You can create one from Main chat." />
  </div>
  return <div className="page"><div className="spread"><Heading title="Your spaces" description="Past runs, decisions, and the artifacts your agent created." /><span className="badge">{spaces.length} spaces</span></div>
    <div className="spread toolbar"><Button className="outline" onClick={() => setOldestFirst(!oldestFirst)}>{oldestFirst ? 'Oldest first' : 'Newest first'}</Button></div>
    {ordered.slice(0, limit).map(({ title, description, date, artifacts, type, index }) => <Button className="thread-row" key={index} onClick={() => openThread(index)}>
      <span className="tile"><Layers /></span><span><strong>{title}</strong><span className="thread-description"><span className="badge">{type}</span> {description}</span><small>{[date, artifacts ? artifacts + (artifacts === 1 ? ' artifact' : ' artifacts') : ''].filter(Boolean).join(' · ')}</small></span>
    </Button>)}
    <div className="spread toolbar"><small>Showing {Math.min(limit, rows.length)} of {rows.length} spaces</small>{rows.length > limit && <Button className="outline" onClick={() => setLimit(rows.length)}>More ↓</Button>}</div>
  </div>
}

export function SearchSpaces({ spaces, openThread, messages }: SpaceListProps & { messages: Record<number, string[]> }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All')
  const [space, setSpace] = useState('all')
  const terms = query.toLowerCase().trim().split(/\s+/)
  const spaceResults = spaces.map((space, index) => ['Spaces', space.title, space.description, index] as const)
  const messageResults = spaces.flatMap(({ title }, index) => (messages[index] ?? []).map(message => ['Messages', title, message, index] as const))
  const matches = [...spaceResults, ...messageResults].filter(([type, title, excerpt, index]) =>
    (filter === 'All' || filter === type) &&
    (space === 'all' || space === String(index)) &&
    terms.every(term => [title, excerpt, spaces[index].title, spaces[index].type].join(' ').toLowerCase().includes(term)),
  )

  return <div className="page">
    <Heading title="Search spaces and messages" description="Find a space or a message from a loaded conversation." />
    <div className="search-box row"><Search /><input autoFocus aria-label="Search spaces" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search spaces…" /></div>
    <div className="eyebrow">{matches.length} {matches.length === 1 ? 'result' : 'results'}</div>
    <div className="spread toolbar">
      <Filters items={['All', 'Spaces', 'Messages']} label="Result type" value={filter} onChange={setFilter} />
      <select aria-label="Search scope" value={space} onChange={event => setSpace(event.target.value)}>
        <option value="all">In all spaces</option>
        {spaces.map(({ title }, index) => <option key={index} value={index}>{title}</option>)}
      </select>
    </div>
    {matches.map(([type, title, excerpt, index], resultIndex) => <Button className="thread-row search-result" key={resultIndex} onClick={() => openThread(index)}>
      <span className="tile">{type === 'Spaces' ? <Layers /> : <Search />}</span><span><small className="eyebrow">{type === 'Messages' ? 'Message' : 'Space'}</small><strong>{title}</strong><span className="thread-description">{excerpt}</span><small>{spaces[index].date}</small></span>
    </Button>)}
    {!matches.length && <p>No matching results.</p>}
  </div>
}
