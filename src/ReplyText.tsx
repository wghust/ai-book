import { memo, type ReactNode } from 'react'
import { parser } from '@lezer/markdown'

type Node = ReturnType<typeof parser.parse>['topNode']

function render(node: Node, text: string): ReactNode {
  const raw = text.slice(node.from, node.to)
  const key = node.from
  function children(withText = false) {
    const out: ReactNode[] = []
    let pos = node.from
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (withText && child.from > pos) out.push(text.slice(pos, child.from))
      out.push(render(child, text))
      pos = child.to
    }
    if (withText) out.push(text.slice(pos, node.to))
    return out
  }
  switch (node.name) {
    case 'Document':
      return children()
    case 'Paragraph':
      return <p key={key}>{children(true)}</p>
    case 'BulletList':
      return <ul key={key}>{children()}</ul>
    case 'OrderedList':
      return (
        <ol key={key} start={parseInt(raw, 10) || 1}>
          {children()}
        </ol>
      )
    case 'ListItem':
      return <li key={key}>{children()}</li>
    case 'StrongEmphasis':
      return <strong key={key}>{children(true)}</strong>
    case 'Emphasis':
      return <em key={key}>{children(true)}</em>
    case 'InlineCode':
      return <code key={key}>{children(true)}</code>
    case 'Blockquote':
      return <blockquote key={key}>{children()}</blockquote>
    case 'FencedCode':
    case 'CodeBlock':
      return (
        <pre key={key}>
          <code>
            {node
              .getChildren('CodeText')
              .map((n) => text.slice(n.from, n.to))
              .join('\n')}
          </code>
        </pre>
      )
    case 'HorizontalRule':
      return <hr key={key} />
    case 'HardBreak':
      return <br key={key} />
    case 'EmphasisMark':
    case 'CodeMark':
    case 'ListMark':
    case 'HeaderMark':
    case 'QuoteMark':
      return null
    default:
      return /^(ATX|Setext)Heading/.test(node.name) ? <h4 key={key}>{children(true)}</h4> : raw
  }
}

export const ReplyText = memo(function ReplyText({ text }: { text: string }) {
  return <div className="reply-text">{render(parser.parse(text).topNode, text)}</div>
})
