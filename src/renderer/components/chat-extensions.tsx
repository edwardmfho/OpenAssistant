import { useState } from 'react'
import { isChatExtensions, type ChatExtensions } from '../../shared/ipc'
import { Button } from './design'

const storageKey = 'openassistant.chat-extensions'

export function loadChatExtensions(): ChatExtensions {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (isChatExtensions(saved)) return saved
  } catch {
    // Unreadable settings use the default chat configuration.
  }
  return { mcpServers: [], skillLibraries: [] }
}

export function ChatExtensionsForm() {
  const [extensions, setExtensions] = useState(loadChatExtensions)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [path, setPath] = useState('')
  const [error, setError] = useState('')

  function save(next: ChatExtensions, invalidMessage: string) {
    if (!isChatExtensions(next)) {
      setError(invalidMessage)
      return false
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setExtensions(next)
      setError('')
      return true
    } catch {
      setError('Chat tools could not be saved on this device.')
      return false
    }
  }

  return <>
    <form className="card" onSubmit={event => {
      event.preventDefault()
      if (save({ ...extensions, mcpServers: [...extensions.mcpServers, { name: name.trim(), url: url.trim() }] },
        'Use a unique name and an HTTP or HTTPS endpoint without embedded credentials or a fragment.')) {
        setName('')
        setUrl('')
      }
    }}>
      <h3>MCP servers</h3>
      <p>Add trusted Streamable HTTP servers to make their tools available in chat with a tool-capable model.</p>
      {extensions.mcpServers.map(server => <div className="spread setting-row" key={server.name}>
        <div className="chat-extension-entry"><strong>{server.name}</strong><small>{server.url}</small></div>
        <Button type="button" aria-label={`Remove MCP server ${server.name}`} onClick={() =>
          save({ ...extensions, mcpServers: extensions.mcpServers.filter(item => item !== server) }, '')}>Remove</Button>
      </div>)}
      <label className="field">Server name
        <input value={name} onChange={event => setName(event.target.value)} required maxLength={24}
          pattern={String.raw`[a-z][a-z0-9\-]{0,23}`} placeholder="my-server" spellCheck={false} />
      </label>
      <label className="field">Server URL
        <input type="url" value={url} onChange={event => setUrl(event.target.value)} required maxLength={1024}
          placeholder="https://example.com/mcp" spellCheck={false} />
      </label>
      <Button type="submit" className="primary" disabled={extensions.mcpServers.length >= 6}>Add MCP server</Button>
    </form>
    <form className="card" onSubmit={event => {
      event.preventDefault()
      if (save({ ...extensions, skillLibraries: [...extensions.skillLibraries, path.trim()] },
        'Enter an absolute folder path that has not already been added.')) setPath('')
    }}>
      <h3>Agent skills</h3>
      <p>Add a trusted folder containing skill folders with a SKILL.md file in each.</p>
      {extensions.skillLibraries.map(library => <div className="spread setting-row" key={library}>
        <span className="chat-extension-entry">{library}</span>
        <Button type="button" aria-label={`Remove skill library ${library}`} onClick={() =>
          save({ ...extensions, skillLibraries: extensions.skillLibraries.filter(item => item !== library) }, '')}>Remove</Button>
      </div>)}
      <label className="field">Skill library path
        <input value={path} onChange={event => setPath(event.target.value)} required maxLength={512} spellCheck={false} />
      </label>
      <Button type="submit" className="primary" disabled={extensions.skillLibraries.length >= 4}>Add skill library</Button>
    </form>
    {error && <p role="alert">{error}</p>}
  </>
}
