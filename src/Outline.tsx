import { useMemo, useState } from 'react'
import { Icon } from './Icon'
import type { Heading } from './editor/markdown'

type Branch = Heading & { children: Branch[] }

function hierarchy(headings: Heading[]) {
  const roots: Branch[] = []
  const parents: Branch[] = []
  for (const heading of headings) {
    while (parents.length && parents[parents.length - 1].level >= heading.level) parents.pop()
    const branch = { ...heading, children: [] }
    const siblings = parents.at(-1)?.children ?? roots
    siblings.push(branch)
    parents.push(branch)
  }
  return roots
}

type Props = { headings: Heading[]; cursor: number; jump: (heading: Heading) => void }
export function Outline({ headings, cursor, jump }: Props) {
  const roots = useMemo(() => hierarchy(headings), [headings])
  let active: Heading | undefined
  for (const heading of headings) {
    if (heading.pos > cursor) break
    active = heading
  }
  if (!roots.length) return <p className="outline-empty">输入标题后，可在这里跳转章节。</p>
  return <nav aria-label="标题大纲">
    <ul>{roots.map((branch, index) => <OutlineItem key={index} branch={branch} depth={0} active={active?.pos} jump={jump}/>)}</ul>
  </nav>
}

type ItemProps = { branch: Branch; depth: number; active?: number; jump: Props['jump'] }
function OutlineItem({ branch, depth, active, jump }: ItemProps) {
  const [expanded, setExpanded] = useState(true)
  const label = branch.title || '无标题'
  const hasChildren = branch.children.length > 0
  const selected = branch.pos === active
  return <li>
    <div className={'outline-row' + (selected ? ' selected' : '')} style={{ paddingLeft: depth * 13 }}>
      {hasChildren && <button className="disclosure" aria-expanded={expanded}
        aria-label={(expanded ? '收起' : '展开') + label} onClick={() => setExpanded(!expanded)}>
        <Icon name="down"/>
      </button>}
      <button className="heading-link" title={label} aria-current={selected ? 'location' : undefined}
        onClick={() => jump(branch)}><Icon name="page"/><span>{label}</span></button>
    </div>
    {hasChildren && expanded && <ul>{branch.children.map((child, index) =>
      <OutlineItem key={index} branch={child} depth={depth + 1} active={active} jump={jump}/>)}</ul>}
  </li>
}
