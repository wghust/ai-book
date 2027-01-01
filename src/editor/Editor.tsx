import { useLayoutEffect, useMemo, useRef } from 'react'
import { Compartment, EditorState, type Text } from '@codemirror/state'
import { EditorView, showTooltip, drawSelection, keymap, placeholder } from '@codemirror/view'
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownKeymap } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { search } from '@codemirror/search'
import { characterCount } from './statistics'
import { liveMarkdown } from './markdown'

type Props = {
  id: string; initial: string | Text; path: string | null; source: boolean; plainText?: boolean
  canEdit: () => boolean
  onReady: (view: EditorView | null) => void
  onQuote?: (passage: { from: number; text: string }) => void
  onEdit: (text: Text) => void
  onCount: (count: number) => void
  onCursor: (position: number) => void
}
export function Editor(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef(props)
  current.current = props
  const mode = useRef(new Compartment())
  const view = useRef<EditorView | null>(null)
  const extensions = useMemo(() => props.source || props.plainText ? [] : liveMarkdown(props.id, props.path),
    [props.id, props.path, props.source, props.plainText])
  useLayoutEffect(() => {
    const p = current.current
    const instance = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: p.initial, extensions: [
        p.plainText ? [] : markdown({ extensions: GFM, addKeymap: false }), history(), drawSelection(), characterCount,
        // FindBar provides the controls. Use CodeMirror's visible-range highlighting.
        search({ createPanel() {
          const dom = document.createElement('div')
          dom.hidden = true
          return { dom }
        } }),
        EditorState.changeFilter.of(tr => !tr.docChanged || current.current.canEdit()),
        keymap.of([...(p.plainText ? [] : markdownKeymap), ...historyKeymap, ...defaultKeymap, indentWithTab]),
        showTooltip.compute(['selection', 'doc'], state => {
          const range = state.selection.main
          if (range.empty || !current.current.onQuote) return null
          return {
            pos: range.head, above: range.head === range.from, offset: { x: 0, y: 6 },
            create(editor) {
              const dom = document.createElement('button')
              dom.className = 'quote-selection'
              dom.textContent = '插入到对话'
              dom.onmousedown = event => event.preventDefault()
              dom.onclick = () => {
                const { from, to } = editor.state.selection.main
                if (from === to) return
                current.current.onQuote?.({ from, text: editor.state.sliceDoc(from, to) })
                editor.dispatch({ selection: { anchor: to } })
              }
              return { dom }
            },
          }
        }),
        EditorView.lineWrapping, placeholder('开始写作…'),
        EditorView.scrollMargins.of(view => {
          const surface = view.dom.closest('main')
          return { top: surface?.querySelector('.find-bar') ? 0 : (surface?.querySelector('header')?.offsetHeight ?? 0) }
        }),
        EditorView.contentAttributes.of({ 'aria-label': p.plainText ? 'TXT 正文' : 'Markdown 正文', spellcheck: 'false' }),
        mode.current.of(extensions),
        EditorView.updateListener.of(update => {
          if (update.selectionSet || update.docChanged) current.current.onCursor(update.state.selection.main.head)
          if (update.docChanged) {
            current.current.onCount(update.state.field(characterCount))
            current.current.onEdit(update.state.doc)
          }
        }),
      ] }),
    })
    const container = host.current!
    const onScroll = () => container.toggleAttribute('data-scrolled', instance.scrollDOM.scrollTop > 1)
    instance.scrollDOM.addEventListener('scroll', onScroll, { passive: true })
    view.current = instance
    p.onReady(instance)
    p.onCount(instance.state.field(characterCount))
    p.onCursor(instance.state.selection.main.head)
    instance.focus()
    return () => {
      instance.scrollDOM.removeEventListener('scroll', onScroll)
      container.removeAttribute('data-scrolled')
      p.onReady(null)
      instance.destroy()
      view.current = null
    }
  }, [props.id, props.plainText])
  useLayoutEffect(() => {
    const editor = view.current
    if (!editor) return
    if (mode.current.get(editor.state) !== extensions) editor.dispatch({ effects: mode.current.reconfigure(extensions) })
    // A source-mode caret may be on a hidden heading prefix or table delimiter.
    if (!props.source && !props.plainText) editor.dispatch({ selection: editor.state.selection })
  }, [extensions])
  return <div className={'editor-host' + (props.plainText ? ' plain-text' : props.source ? ' source' : '')} ref={host} />
}
