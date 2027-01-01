import { EditorSelection, EditorState, Prec, StateField, type Range } from '@codemirror/state'
import { BlockWrapper, Decoration, EditorView, keymap, WidgetType } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'

type Cell = { from: number; to: number; rawFrom: number; rawTo: number; wrapperEnd: number }
type Row = { cells: Cell[]; end: number; closed: boolean }

function readRow(state: EditorState, node: SyntaxNode): Row {
  let start = node.from
  const cells: Cell[] = []
  const add = (end: number, wrapperEnd: number) => {
    const raw = state.sliceDoc(start, end)
    const from = start + raw.length - raw.trimStart().length
    cells.push({ from, to: from + raw.trim().length, rawFrom: start, rawTo: end, wrapperEnd })
  }
  for (const pipe of node.getChildren('TableDelimiter')) {
    if (start !== node.from || state.sliceDoc(start, pipe.from).trim()) add(pipe.from, pipe.to)
    start = pipe.to
  }
  const closed = cells.length > 0 && !state.sliceDoc(start, node.to).trim()
  if (!closed) add(node.to, node.to)
  cells[cells.length - 1].wrapperEnd = node.to
  return { cells, end: node.to, closed }
}

// Ragged Markdown rows have implicit empty cells. Only materialize their
// delimiters when the writer first types in one.
class MissingCell extends WidgetType {
  constructor(readonly at: number, readonly prefix: string, readonly column: number) { super() }
  eq(other: MissingCell) { return other.at === this.at && other.prefix === this.prefix && other.column === this.column }
  toDOM(view: EditorView) {
    const input = document.createElement('input')
    input.className = 'md-table-cell md-missing-cell'
    input.style.gridColumn = String(this.column + 1)
    input.setAttribute('aria-label', '填写第 ' + (this.column + 1) + ' 列')
    const commit = () => {
      if (!input.isConnected || !input.value) return
      const value = escapePipes(input.value)
      const text = this.prefix + value
      input.value = ''
      view.dispatch({ changes: { from: this.at, insert: text + ' |' },
        selection: { anchor: this.at + text.length }, userEvent: 'input.type' })
      view.focus()
    }
    input.onkeydown = e => {
      if (e.isComposing || !['Tab', 'Enter', 'Escape'].includes(e.key)) return
      e.preventDefault()
      const row = view.state.field(tables).rows.get(view.state.doc.lineAt(this.at).from)
      if (!row) return
      const siblings = Array.from(input.parentElement!.querySelectorAll<HTMLInputElement>('.md-missing-cell'))
      const index = siblings.indexOf(input)
      const direction = e.shiftKey ? -1 : 1
      const next = siblings[index + direction]
      if (e.key !== 'Escape' && next) { next.focus(); return }
      view.focus()
      if (direction < 0 || e.key === 'Escape') select(view, row.cells.at(-1)!.to)
      else adjacentRow(view, row, direction)
    }
    input.oninput = e => { if (!(e as InputEvent).isComposing) commit() }
    input.addEventListener('compositionend', commit)
    return input
  }
}

const boundary = Decoration.mark({ class: 'md-cell-boundary', attributes: { 'aria-hidden': 'true' } })

function build(state: EditorState) {
  const structure: Range<Decoration>[] = [], layout: Range<Decoration>[] = []
  const rows = new Map<number, Row>()
  const wrappers: Range<BlockWrapper>[] = []
  const dividers = new Set<number>()
  const hidden = (from: number, to: number) => {
    if (from < to) structure.push(boundary.range(from, to))
  }
  syntaxTree(state).iterate({ enter(n) {
    if (n.name !== 'Table') return
    const table = n.node
    const nodes = [...table.getChildren('TableHeader'), ...table.getChildren('TableRow')]
    const data = nodes.map(node => readRow(state, node))
    const columns = data.reduce((width, row) => Math.max(width, row.cells.length), 1)
    const divider = table.getChild('TableDelimiter')!
    const aligns = state.sliceDoc(divider.from, divider.to).trim().replace(/^\||\|$/g, '').split('|').map(s => {
      const mark = s.trim()
      return mark.endsWith(':') ? mark.startsWith(':') ? 'center' : 'right' : 'left'
    })
    const dividerStart = state.doc.lineAt(divider.from).from
    dividers.add(dividerStart)
    wrappers.push(BlockWrapper.create({ tagName: 'div', attributes: { class: 'md-table', role: 'table',
      style: '--table-columns: ' + columns } }).range(state.doc.lineAt(table.from).from, table.to))
    structure.push(Decoration.line({ class: 'md-table-divider' }).range(dividerStart))
    nodes.forEach((node, r) => {
      const row = data[r], lineStart = state.doc.lineAt(node.from).from
      rows.set(lineStart, row)
      structure.push(Decoration.line({ attributes: { class: 'md-table-row' + (r === 0 ? ' md-table-header' : ''),
        role: 'row' } }).range(lineStart))
      hidden(lineStart, node.from)
      let start = node.from
      row.cells.forEach((cell, c) => {
        // Include a delimiter in each wrapper so even || has a clickable box.
        const end = cell.wrapperEnd
        if (start < end) {
          layout.push(Decoration.mark({ attributes: { class: 'md-table-cell', role: r ? 'cell' : 'columnheader',
            'data-column': String(c), style: 'grid-column:' + (c + 1) + ';text-align:' + (aligns[c] ?? 'left') } }).range(start, end))
          hidden(start, cell.from)
          hidden(cell.to, end)
        }
        start = end
      })
      for (let c = row.cells.length; c < columns; c++) {
        const prefix = (row.closed ? '' : ' |') + ' |'.repeat(c - row.cells.length) + ' '
        structure.push(Decoration.widget({ widget: new MissingCell(row.end, prefix, c), side: 1 + c }).range(row.end))
      }
    })
    return false
  } })
  return { rows, dividers, wrappers: BlockWrapper.set(wrappers), structure: Decoration.set(structure, true), layout: Decoration.set(layout, true) }
}

const tables = StateField.define({
  create: build,
  update: (old, tr) => tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? build(tr.state) : old,
  provide: field => [
    EditorView.blockWrappers.from(field, v => v.wrappers),
    EditorView.decorations.from(field, v => v.structure),
    EditorView.outerDecorations.from(field, v => v.layout),
  ],
})

function location(state: EditorState, pos: number) {
  const row = state.field(tables).rows.get(state.doc.lineAt(pos).from)
  const index = row?.cells.findIndex(cell => pos >= cell.rawFrom && pos <= cell.rawTo) ?? -1
  return row && index >= 0 ? { row, index, cell: row.cells[index] } : null
}

function select(view: EditorView, pos: number) {
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
  return true
}

function adjacentRow(view: EditorView, row: Row, direction: number, createParagraph = true) {
  const { state } = view
  let line = state.doc.lineAt(row.end).number + direction
  if (line >= 1 && line <= state.doc.lines && dividerAt(state, state.doc.line(line).from)) line += direction
  if (line < 1) return select(view, row.cells[0].from)
  if (line > state.doc.lines) return createParagraph ? leaveTable(view) : true
  const adjacent = state.doc.line(line)
  if (direction > 0 && !adjacent.text.trim()) {
    // Keep the blank separator when writing the first paragraph after a table.
    if (line < state.doc.lines) return select(view, state.doc.line(line + 1).from)
    if (createParagraph) return leaveTable(view)
  }
  const next = state.field(tables).rows.get(adjacent.from)
  const pos = direction > 0 ? next?.cells[0].from ?? adjacent.from : next?.cells.at(-1)?.to ?? adjacent.to
  return select(view, pos)
}

function step(view: EditorView, direction: number, createParagraph = true) {
  const here = location(view.state, view.state.selection.main.head)
  if (!here) return false
  const target = here.row.cells[here.index + direction]
  if (target) return select(view, target.from)
  if (direction > 0) {
    const node = view.domAtPos(here.cell.from).node
    const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line')
    const missing = line?.querySelector<HTMLInputElement>('.md-missing-cell')
    if (missing) { missing.focus(); return true }
  }
  return adjacentRow(view, here.row, direction, createParagraph)
}

function dividerAt(state: EditorState, pos: number) {
  return state.field(tables).dividers.has(state.doc.lineAt(pos).from)
}

function escapePipes(text: string) {
  return text.replace(/(\\*)\|/g, (match, escapes: string) => escapes.length % 2 ? match : '\\' + match)
}

function cellInput(state: EditorState, cell: Cell, from: number, to: number, text: string) {
  const before = state.sliceDoc(cell.rawFrom, from)
  let value = escapePipes(text.replace(/[\r\n]+/g, ' '))
  const trailingSlashes = (s: string) => s.match(/\\+$/)?.[0].length ?? 0
  if (text.startsWith('|') && trailingSlashes(before) % 2) value = '\\' + value
  // Keep a trailing backslash from escaping the following column separator.
  const padding = to === cell.rawTo && state.sliceDoc(to, to + 1) === '|'
    && trailingSlashes(before + value) % 2 ? ' ' : ''
  return { value, insert: value + padding }
}

export const visualTables = [
  tables,
  EditorView.mouseSelectionStyle.of((view, event) => {
    const el = (event.target as Element).closest<HTMLElement>('[data-column]')
    if (!el || event.detail > 1 || event.button !== 0) return null
    const point = (e: MouseEvent) => {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head
      const cellElement = (e.target as Element).closest<HTMLElement>('[data-column]')
      if (!cellElement) return pos
      const line = view.state.doc.lineAt(view.posAtDOM(cellElement))
      const cell = view.state.field(tables).rows.get(line.from)?.cells[Number(cellElement.dataset.column)]
      return cell ? Math.max(cell.from, Math.min(cell.to, pos)) : pos
    }
    let anchor = event.shiftKey ? view.state.selection.main.anchor : point(event)
    return { get: e => EditorSelection.single(anchor, point(e)), update(u) { anchor = u.changes.mapPos(anchor) } }
  }),
  EditorView.clipboardInputFilter.of((text, state) => {
    const sel = state.selection.main
    const here = location(state, sel.from)
    return here && sel.to <= here.cell.rawTo ? cellInput(state, here.cell, sel.from, sel.to, text).insert : text
  }),
  EditorState.transactionFilter.of(tr => {
    if (!tr.selection || !tr.newSelection.main.empty || tr.docChanged || tr.reconfigured) return tr
    const state = tr.startState
    const pos = tr.newSelection.main.head
    const line = state.doc.lineAt(pos)
    const rows = state.field(tables).rows
    const row = rows.get(line.from)
    const forward = pos >= state.selection.main.head
    let target = pos
    if (row && !location(state, pos)) {
      target = forward ? (row.cells.find(c => c.from > pos) ?? row.cells.at(-1)!).from
        : ([...row.cells].reverse().find(c => c.to < pos) ?? row.cells[0]).to
      if (pos < row.cells[0].from) target = row.cells[0].from
      if (pos > row.cells.at(-1)!.to) target = row.cells.at(-1)!.to
    } else if (dividerAt(state, pos)) {
      const next = line.number + (forward ? 1 : -1)
      if (next <= state.doc.lines && next >= 1) {
        const adjacent = state.doc.line(next)
        target = forward ? rows.get(adjacent.from)?.cells[0].from ?? adjacent.from
          : rows.get(adjacent.from)?.cells.at(-1)?.to ?? adjacent.to
      } else target = rows.get(state.doc.line(line.number - 1).from)!.cells.at(-1)!.to
    }
    return target === pos ? tr : [tr, { selection: { anchor: target }, sequential: true }]
  }),
  EditorState.changeFilter.of(tr => {
    if (!tr.isUserEvent('delete')) return true
    const state = tr.startState
    const sel = state.selection.main
    const here = location(state, sel.from)
    if (!here || sel.to > here.cell.rawTo) return true
    // Word and line deletion on macOS must stop at the cell boundary too.
    return [0, here.cell.rawFrom, here.cell.rawTo, state.doc.length]
  }),
  EditorView.inputHandler.of((view, from, to, text) => {
    const here = location(view.state, from)
    if (!here || to > here.cell.rawTo) return false
    const { value, insert } = cellInput(view.state, here.cell, from, to, text)
    if (insert === text) return false
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + value.length }, userEvent: 'input' })
    return true
  }),
  Prec.high(keymap.of([
    { key: 'Tab', run: v => step(v, 1), shift: v => step(v, -1) },
    { key: 'Enter', run: v => step(v, 1) },
    ...(['ArrowLeft', 'ArrowRight'] as const).map(key => ({ key, run: (view: EditorView) => {
      const sel = view.state.selection.main
      const here = location(view.state, sel.head)
      const left = key === 'ArrowLeft'
      if (!sel.empty || !here || sel.head !== (left ? here.cell.from : here.cell.to)) return false
      const next = here.row.cells[here.index + (left ? -1 : 1)]
      if (next) return select(view, left ? next.to : next.from)
      return step(view, left ? -1 : 1, false)
    } })),
    ...(['Backspace', 'Delete'] as const).map(key => ({ key, run: (view: EditorView) => {
      const sel = view.state.selection.main, here = location(view.state, sel.head)
      return sel.empty && !!here && sel.head === (key === 'Backspace' ? here.cell.from : here.cell.to)
    } })),
  ])),
]

function leaveTable(view: EditorView) {
  const end = view.state.doc.length
  const separator = view.state.doc.lineAt(end).text.trim() ? '\n\n' : '\n'
  view.dispatch({ changes: { from: end, insert: separator }, selection: { anchor: end + separator.length }, userEvent: 'input' })
  return true
}
