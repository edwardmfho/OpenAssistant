import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const remarkPlugins = [remarkGfm]

export function ChatMarkdown({ text }: { text: string }) {
  return <div className="chat-markdown">
    <Markdown
      skipHtml
      remarkPlugins={remarkPlugins}
      components={{
        a: ({ href, children }) => href && /^https?:\/\//i.test(href)
          ? <a href={href} onClick={event => {
            event.preventDefault()
            void window.desktop.openExternalLink(href)
          }}>{children}</a>
          : <>{children}</>,
        img: ({ alt }) => alt ?? null,
        table: ({ children }) => <div className="chat-markdown-table"><table>{children}</table></div>,
      }}
    >
      {text}
    </Markdown>
  </div>
}
