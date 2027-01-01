// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { forceParsing } from '@codemirror/language'
import { GFM } from '@lezer/markdown'
import { headings, liveMarkdown } from '../src/editor/markdown'

let view: EditorView
const mode = new Compartment()
function editor(text: string) {
  view = new EditorView({ parent: document.body, state: EditorState.create({
    doc: text, selection: {anchor: text.length}, extensions: [history(), markdown({ extensions: GFM }), mode.of(liveMarkdown('fixture', null))],
  }) })
  // Parsing can continue on an idle callback when the machine is under load.
  forceParsing(view, view.state.doc.length, 1000)
}
afterEach(() => view?.destroy())

test('writing in an empty cell keeps the grid, its column alignment and the original Markdown', () => {
  const text = '# 目标\n\n| A | B | C |\n|:---|:---:|---:|\n| 甲 || **丙** |\n\n尾'
  editor(text)
  const cells = view.dom.querySelectorAll<HTMLElement>('[role=cell]')
  expect(cells).toHaveLength(3)
  expect(cells[1].style.textAlign).toBe('center')
  expect(cells[2].querySelector('.md-strong')?.textContent).toBe('丙')
  const pos = text.indexOf('||') + 1
  view.dispatch({ selection: { anchor: pos } })
  expect(view.state.doc.toString()).toBe(text)
  expect(view.dom.querySelector('[role=table]')).toBeTruthy()
  view.dispatch(view.state.replaceSelection('待评审'))
  expect(view.state.doc.toString()).toBe(text.replace('||', '|待评审|'))
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf('**丙'))
  view.dispatch({ effects: mode.reconfigure([]) })
  expect(view.dom.querySelector('[role=table]')).toBeNull()
  expect(undo(view)).toBe(true)
  expect(view.state.doc.toString()).toBe(text)
})

test('leaving the last cell keeps the following paragraph outside the table', () => {
  const text = 'A | B\n---|---\n甲 | 乙\n\n正文'
  editor(text)
  view.dispatch({ selection: { anchor: text.indexOf('乙') } })
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  view.dispatch(view.state.replaceSelection('新'))
  expect(view.state.doc.toString()).toBe(text.replace('正文', '新正文'))
  expect(view.dom.querySelector('[role=table]')?.textContent).not.toContain('新正文')
})

test('typing in an implicit cell extends only the short row and escapes a literal pipe', () => {
  const text = 'A | B | C\n---|---|---\n甲 | 乙\n\n正文'
  editor(text)
  const missing = view.dom.querySelector<HTMLInputElement>('.md-missing-cell')!
  missing.focus()
  expect(view.state.doc.toString()).toBe(text)
  missing.value = '丙|丁'
  missing.dispatchEvent(new Event('input', { bubbles: true }))
  expect(view.state.doc.toString()).toBe(text.replace('甲 | 乙', '甲 | 乙 | 丙\\|丁 |'))
  expect(view.dom.querySelectorAll('[role=cell]')).toHaveLength(3)
  expect(undo(view)).toBe(true)
  expect(view.state.doc.toString()).toBe(text)
})

test('headings and inline formatting stay rendered at the caret and are editable as source on demand', () => {
  const text = '# **标题** #\n\n###### 小标题\n\n正文'
  editor(text)
  view.dispatch({ selection: { anchor: 0 } })
  expect(view.state.selection.main.head).toBe(2)
  expect(view.dom.querySelector('.h1')?.textContent).toBe('标题')
  view.dispatch({ selection: { anchor: text.indexOf('题') } })
  view.dispatch(view.state.replaceSelection('新'))
  expect(view.dom.querySelector('.md-strong')?.textContent).toBe('标新题')
  view.dispatch({ selection: { anchor: text.indexOf('小标题') + 2 } })
  expect(view.dom.querySelector('.h6')?.textContent).toBe('小标题')
  view.dispatch({ effects: mode.reconfigure([]) })
  expect(view.contentDOM.textContent).toContain('# **标新题** #')
  expect(undo(view)).toBe(true)
  expect(view.state.doc.toString()).toBe(text)
})

test('checkbox edits are undoable across mode changes with selection and comments intact', () => {
  const text = '---\ntitle: Q1\n---\n\n<!-- 插件 -->\n\n- [ ] 下一步\n\n正文'
  editor(text)
  view.dom.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  expect(view.state.doc.toString()).toBe(text.replace('[ ]', '[x]'))
  view.dispatch({selection:{ anchor:2, head:8 }})
  view.dispatch({effects:mode.reconfigure([])})
  view.dispatch({effects:mode.reconfigure(liveMarkdown('fixture', null))})
  expect([view.state.selection.main.from,view.state.selection.main.to]).toEqual([2,8])
  expect(undo(view)).toBe(true)
  expect(view.state.doc.toString()).toBe(text)
})
test('outline excludes fenced headings and includes the last chapter of a long file', () => {
  const text = '# 规划\n\n~~~md\n# 示例\n~~~\n' + '普通段落用于模拟长文。\n\n'.repeat(9500) + '\n## 最后'
  const state = EditorState.create({doc:text,extensions:[markdown({extensions:GFM})]})
  expect(headings(state).map(h=>h.title)).toEqual(['规划','最后'])
})

test('list wrap decorations follow source prefixes without changing nested list text', () => {
  const text = '10. 评审范围（In Scope）\n    - 核对验收条件\n\n正文'
  editor(text)
  const items = view.dom.querySelectorAll<HTMLElement>('.md-list-line')
  expect(items).toHaveLength(2)
  expect(items[0].style.getPropertyValue('--list-prefix')).toContain('3ch')
  expect(items[1].style.getPropertyValue('--list-prefix')).toContain('4')
  expect(view.state.doc.toString()).toBe(text)
})

test('caret movement reuses formatting until the selection reaches an inline image', () => {
  const text = '# 湖畔\n\n普通段落\n\n![湖](lake.png)\n\n尾声'
  const state = EditorState.create({
    doc: text,
    selection: { anchor: text.length },
    extensions: [markdown({ extensions: GFM }), liveMarkdown('fixture', null)],
  })
  const move = (s: EditorState, anchor: number) => s.update({ selection: { anchor } }).state
  const decoration = (s: EditorState) => s.facet(EditorView.decorations)[0]
  const paragraph = move(state, text.indexOf('普通'))
  expect(decoration(paragraph)).toBe(decoration(state))
  const image = move(paragraph, text.indexOf('lake'))
  expect(decoration(image)).not.toBe(decoration(paragraph))
  expect(decoration(move(image, text.length))).not.toBe(decoration(image))
})
