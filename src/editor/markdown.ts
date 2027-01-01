import { EditorState, StateField, Transaction, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { parser, GFM } from '@lezer/markdown'
import { visualTables } from './table'
import { invoke } from '@tauri-apps/api/core'

export type Heading = { title: string; level: number; pos: number }
const outlineParser = parser.configure(GFM)
const headingPattern = /^(?:ATX|Setext)Heading([1-6])$/
export function headings(state: EditorState): Heading[] {
  const items: Heading[] = []
  const cached = syntaxTree(state)
  const tree = cached.length === state.doc.length ? cached : outlineParser.parse(state.doc.toString())
  tree.iterate({ enter(node) {
    const match = headingPattern.exec(node.name)
    if (match) {
      const title = state.doc.lineAt(node.from).text.trim().replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, '')
      items.push({ title, level: Number(match[1]), pos: node.from })
    }
  } })
  return items
}

function placeCursor(view: EditorView, pos: number) {
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
  view.focus()
}

class TaskBox extends WidgetType {
  constructor(readonly at: number, readonly done: boolean) { super() }
  eq(other: TaskBox) { return this.at === other.at && this.done === other.done }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = this.done
    box.setAttribute('aria-label', '切换任务完成状态')
    box.onmousedown = event => event.preventDefault()
    box.onchange = () => view.dispatch({ changes: { from: this.at, to: this.at + 3, insert: this.done ? '[ ]' : '[x]' }, userEvent: 'input' })
    return box
  }
}

class Picture extends WidgetType {
  constructor(readonly id: string, readonly path: string | null, readonly url: string, readonly alt: string, readonly at: number) { super() }
  eq(other: Picture) {
    return this.id === other.id && this.path === other.path && this.url === other.url && this.alt === other.alt && this.at === other.at
  }
  toDOM(view: EditorView) {
    const element = document.createElement('span')
    element.className = 'picture'
    element.textContent = this.alt || this.url
    element.title = this.url
    element.onmousedown = event => { event.preventDefault(); placeCursor(view, this.at + 2) }
    if (!this.path) { element.title = '保存文稿后可显示本地图片'; return element }
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(this.url)) return element
    let relative = this.url
    try { relative = decodeURIComponent(relative) } catch { /* Literal file name. */ }
    void invoke<string>('read_image', { id: this.id, relative }).then(src => {
      const image = document.createElement('img')
      image.alt = this.alt
      image.decoding = 'async'
      image.onload = () => view.requestMeasure()
      image.onerror = () => {
        image.onerror = () => { element.textContent = this.alt || this.url }
        void invoke<string>('read_image', { id: this.id, relative, rasterize: true })
          .then(fallback => { image.src = fallback })
          .catch(reason => { element.textContent = this.alt || this.url; element.title = String(reason) })
      }
      image.src = src
      element.replaceChildren(image)
    }).catch(reason => { element.title = String(reason) })
    return element
  }
}

export function liveMarkdown(id: string, path: string | null) {
  function build(state: EditorState) {
    const ranges: Range<Decoration>[] = []
    const atoms: Range<Decoration>[] = []
    const images: { from: number; to: number; active: boolean }[] = []
    const doc = state.doc
    const selected = (from: number, to: number) =>
      state.selection.ranges.some(sel => sel.from <= to && sel.to >= from)
    const line = (pos: number, name: string) => ranges.push(Decoration.line({ class: name }).range(doc.lineAt(pos).from))
    const mark = (from: number, to: number, name: string) => {
      if (to > from) ranges.push(Decoration.mark({ class: name }).range(from, to))
    }
    const hide = (from: number, to: number) => {
      if (to <= from) return
      const range = Decoration.replace({}).range(from, to)
      ranges.push(range)
      atoms.push(range)
    }
    syntaxTree(state).iterate({ enter(n) {
      const { from, to, name } = n
      const node = n.node
      const text = () => doc.sliceString(from, to)
      const parent = node.parent
      const heading = headingPattern.exec(name)
      if (heading) line(from, 'md-heading h' + heading[1])
      if (name === 'HeaderMark' && parent) {
        if (parent.name.startsWith('Setext')) hide(from - 1, to)
        else if (from > parent.from) hide(from - (doc.sliceString(from - 1, from) === ' ' ? 1 : 0), to)
        else {
          const whitespace = /^\s+/.exec(doc.sliceString(to, parent.to))
          if (whitespace) hide(from, to + whitespace[0].length)
        }
      }
      if (name === 'StrongEmphasis') mark(from, to, 'md-strong')
      if (name === 'Emphasis') mark(from, to, 'md-em')
      if (name === 'InlineCode') mark(from, to, 'md-code')
      if (name === 'Strikethrough') mark(from, to, 'md-strike')
      if (['EmphasisMark','CodeMark','StrikethroughMark'].includes(name) && parent && parent.name !== 'FencedCode') hide(from, to)
      if (name === 'ListMark') {
        const box = parent?.getChild('Task')?.getChild('TaskMarker')
        const row = doc.lineAt(from)
        const prefix = doc.sliceString(row.from, from)
        if (/^\s*$/.test(prefix)) {
          // Match the hanging indent to the typed marker; nested items keep their source indentation.
          const indent = prefix.replace(/\t/g, '    ').length
          const markerWidth = box ? '1.7em' : text().length + 'ch'
          ranges.push(Decoration.line({ attributes: {
            class: 'md-list-line',
            style: '--list-prefix: calc(' + indent + ' * 0.3em + ' + markerWidth + ' + 0.3em)',
          } }).range(row.from))
        }
        if (box) hide(from, box.from)
        else mark(from, to, 'md-listmark')
      }
      if (name === 'QuoteMark') { line(from, 'md-quote'); hide(from, to) }
      if (name === 'FencedCode') {
        for (let i = doc.lineAt(from).number; i <= doc.lineAt(to).number; i++) line(doc.line(i).from, 'md-fence')
        return false
      }
      if (name === 'TaskMarker') ranges.push(Decoration.replace({ widget: new TaskBox(from, /x/i.test(text())) }).range(from, to))
      if (name === 'Link') {
        mark(from, to, 'md-link')
        const marks = node.getChildren('LinkMark')
        if (marks.length >= 2) { hide(from, marks[0].to); hide(marks[1].from, to) }
      }
      if (name === 'Image') {
        const active = selected(from, to)
        images.push({ from, to, active })
        if (active) return
        const url = node.getChild('URL')
        if (url) {
          const alt = text().match(/^!\[(.*?)\]/)?.[1] ?? ''
          const widget = new Picture(id, path, doc.sliceString(url.from,url.to).replace(/^<|>$/g,''), alt, from)
          ranges.push(Decoration.replace({ widget }).range(from, to))
          return false
        }
      }
      if (name === 'Escape' && node.parent?.name === 'TableCell') hide(from, from + 1)
    } })
    return { images, decorations: Decoration.set(ranges, true), atoms: Decoration.set(atoms, true) }
  }
  const formatting = StateField.define({
    create: build,
    update(value, tr) {
      if (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return build(tr.state)
      // Only inline images expose their source when the selection crosses them.
      if (tr.selection && value.images.some(({ from, to, active }) =>
        active !== tr.newSelection.ranges.some(sel => sel.from <= to && sel.to >= from)
      )) return build(tr.state)
      return value
    },
    provide: field => [
      EditorView.decorations.from(field, value => value.decorations),
      EditorView.atomicRanges.of(view => view.state.field(field).atoms),
    ],
  })
  return [formatting, visualTables, EditorState.transactionFilter.of(tr => {
    const sel = tr.newSelection.main
    if (!sel.empty || !tr.selection || tr.reconfigured) return tr
    const line = tr.newDoc.lineAt(sel.head)
    const prefix = /^#{1,6}[ \t]+/.exec(line.text)
    if (!prefix || sel.head >= line.from + prefix[0].length) return tr
    const node = syntaxTree(tr.state).resolveInner(line.from, 1)
    if (node.name !== 'HeaderMark') return tr
    const start = line.from + prefix[0].length
    const movingLeft = line.from > 0 && tr.annotation(Transaction.userEvent) === 'select' && tr.startState.selection.main.head === start && !tr.docChanged
    return [tr, { selection: { anchor: movingLeft ? line.from - 1 : start }, sequential: true }]
  })]
}
