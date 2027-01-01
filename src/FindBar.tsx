import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  closeSearchPanel, findNext, findPrevious, openSearchPanel, replaceAll, replaceNext,
  SearchQuery, setSearchQuery,
} from '@codemirror/search'
import type { EditorView } from '@codemirror/view'
import { Icon } from './Icon'

function selectedText(view: EditorView | null) {
  if (!view) return ''
  const { from, to } = view.state.selection.main
  if (to - from > 200) return ''
  const value = view.state.sliceDoc(from, to)
  return value.includes('\n') ? '' : value
}

type Props = { view: EditorView | null; revision: number; close: () => void }

export function FindBar({ view, revision, close }: Props) {
  const [query, setQuery] = useState(() => selectedText(view))
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [replacement, setReplacement] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [count, setCount] = useState<number | null>(null)
  const search = useMemo(() => new SearchQuery({ search: query, literal: true, caseSensitive }), [query, caseSensitive])
  useLayoutEffect(() => {
    if (view) openSearchPanel(view)
    input.current?.focus()
    input.current?.select()
    return () => { if (view?.dom.isConnected) closeSearchPanel(view) }
  }, [view])
  useLayoutEffect(() => {
    if (!view) return
    const spec = new SearchQuery({ search: query, literal: true, caseSensitive, replace: replacement })
    view.dispatch({ effects: setSearchQuery.of(spec) })
  }, [query, caseSensitive, replacement, view])
  useEffect(() => {
    setCount(null)
    if (!view || !search.valid) return
    // Coalesce typing. CodeMirror independently highlights the visible ranges.
    const timer = window.setTimeout(() => {
      const cursor = search.getCursor(view.state)
      let matches = 0
      while (matches < 1000 && !cursor.next().done) matches++
      setCount(matches)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [search, revision, view])

  const disabled = !view || !search.valid || count === 0
  function step(backward: boolean) {
    if (view && !disabled) (backward ? findPrevious : findNext)(view)
  }
  function replaceOne() {
    if (!view || disabled) return
    const { from, to } = view.state.selection.main
    const current = search.getCursor(view.state, from, to).next()
    if (current.done || current.value.from !== from || current.value.to !== to) {
      if (!findNext(view)) return
    }
    replaceNext(view)
  }
  return <div className="find-bar" role="search" onKeyDown={e => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault()
      if (e.target === input.current) step(e.shiftKey)
      else replaceOne()
    }
  }}>
    <div>
      <button aria-label="显示替换" aria-expanded={expanded} title="查找和替换" onClick={() => setExpanded(!expanded)}>
        <Icon name={expanded ? 'down' : 'right'}/>
      </button>
      <input ref={input} aria-label="查找文本" placeholder="在文稿中查找" value={query} onChange={e => setQuery(e.target.value)} />
      <span role="status">{!query ? '' : count === null ? '…' : count >= 1000 ? '999+ 处' : count + ' 处'}</span>
      <button aria-label="区分大小写" title="区分大小写" aria-pressed={caseSensitive} onClick={() => setCaseSensitive(!caseSensitive)}>Aa</button>
      <button aria-label="上一处" title="上一处 ⇧↵" disabled={disabled} onClick={() => step(true)}><Icon name="up"/></button>
      <button aria-label="下一处" title="下一处 ↵" disabled={disabled} onClick={() => step(false)}><Icon name="down"/></button>
      <button aria-label="关闭查找" title="关闭 Esc" onClick={close}><Icon name="x"/></button>
    </div>
    {expanded && <div>
      <input autoFocus aria-label="替换文本" placeholder="替换为" value={replacement} onChange={e => setReplacement(e.target.value)} />
      <button disabled={disabled} onClick={replaceOne}>替换</button>
      <button disabled={disabled} onClick={() => view && replaceAll(view)}>全部替换</button>
    </div>}
  </div>
}
