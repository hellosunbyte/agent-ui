import { memo, useMemo, useRef, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { splitMarkdown } from '../lib/parts.ts'
import { CopyButton } from './CopyButton.tsx'

function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null)
  const className = (children as ReactElement<{ className?: string }> | undefined)?.props?.className ?? ''
  const language = /language-(\S+)/.exec(className)?.[1] ?? 'text'
  return (
    <div className="code-block">
      <div className="code-head"><span>{language}</span><CopyButton withText label="Copy code" text={() => pre.current?.textContent?.replace(/\n$/, '') ?? ''} /></div>
      <pre ref={pre} tabIndex={0}>{children}</pre>
    </div>
  )
}

const isWeb = (url?: string) => /^(https?:|mailto:)/i.test(url ?? '')

const components: Components = {
  pre: CodeBlock,
  // Paths of local files are not pages; opening them would lead nowhere.
  a: ({ href, title, children }) => isWeb(href)
    ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span className="file-link" title={href}>{children}</span>,
  // Never loaded by itself: a picture address can carry data out to a stranger's server.
  img: ({ src, alt }) => typeof src === 'string' && isWeb(src)
    ? <a href={src} target="_blank" rel="noopener noreferrer">{alt || 'Picture'}</a>
    : <span className="file-link">{alt || 'Picture'}</span>,
  table: ({ children }) => <div className="table-wrap" tabIndex={0}><table>{children}</table></div>,
}
const remark: Options['remarkPlugins'] = [[remarkGfm, { singleTilde: false }]]
const highlight: Options['rehypePlugins'] = [rehypeHighlight]

const Block = memo(function Block({ text, plain }: { text: string; plain: boolean }) {
  return <ReactMarkdown remarkPlugins={remark} rehypePlugins={plain ? undefined : highlight} components={components}>{text}</ReactMarkdown>
})

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const blocks = useMemo(() => splitMarkdown(text), [text])
  return (
    <div className="markdown">
      {blocks.map((b, i) => (
        // Colouring a very long block again for each new word is too slow; it gets its colours when it is complete.
        <Block key={i} text={b} plain={(streaming === true && i === blocks.length - 1 && b.length > 6000) || b.length > 100_000} />
      ))}
    </div>
  )
})
