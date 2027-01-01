// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { invoke } from '@tauri-apps/api/core'
import { characterCount } from '../src/editor/statistics'
import { EditorState } from '@codemirror/state'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }))

test('character count follows multi-range changes and ignores whitespace', () => {
  let state = EditorState.create({ doc: '一 二\n🌲 abc', extensions: [characterCount] })
  expect(state.field(characterCount)).toBe(6)
  state = state.update({ changes: [{ from: 0, to: 3, insert: '雪' }, { from: 4, to: 6, insert: '\n ' }] }).state
  expect(state.field(characterCount)).toBe(4)
})

test('quick drafts, undoable replacement and focus mode use the same editor and save the latest text', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(Range.prototype, { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() })
  Object.assign(HTMLDialogElement.prototype, {
    showModal() { this.setAttribute('open','') }, close() { this.removeAttribute('open') },
  })
  let id = 0
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === 'list_drafts' || command === 'runtime_list' || command === 'recent_books') return []
    if (command === 'new_doc') return { id: String(++id), text: '', path: null, revision: 0 }
    if (command === 'save_doc') return { path: '/tmp/新稿.md', warning: null }
    if (command === 'file_info') return { bytes: 24, modified_ms: null }
  })
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => { await import('../src/main') })
  const click = async (label: string) => {
    const btn = Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') || b.textContent) === label)!
    await act(async () => btn.click())
    await act(async () => { await vi.dynamicImportSettled() })
  }
  const input = async (label: string, text: string) => {
    const node = document.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, text)
      node.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const editor = () => EditorView.findFromDOM(document.querySelector('.cm-content')!)!
  await click('项目计划')
  expect(editor().state.doc.toString()).toContain('## 里程碑')
  expect(document.querySelector('.file-status')?.textContent).toContain('未保存')
  await click('返回书籍工作区 ⌘O')
  await click('空白文稿')
  await click('取消')
  await click('返回文稿')
  expect(editor().state.doc.toString()).toContain('## 里程碑')
  await click('返回书籍工作区 ⌘O')
  await click('空白文稿')
  await click('放弃修改')
  const view = editor()
  expect(view.state.doc.length).toBe(0)
  expect(invoke).not.toHaveBeenCalledWith('pick_book', expect.anything())
  act(() => view.dispatch({ changes: { from: 0, insert: 'Book book Book' }, selection: { anchor: 0, head: 4 } }))
  await click('查找 ⌘F')
  expect(document.querySelector<HTMLInputElement>('.find-bar input')!.value).toBe('Book')
  await click('区分大小写')
  await click('显示替换')
  await input('替换文本', '书')
  await click('全部替换')
  expect(view.state.doc.toString()).toBe('书 book 书')
  act(() => { undo(view) })
  expect(view.state.doc.toString()).toBe('Book book Book')
  await click('替换')
  expect(view.state.doc.toString()).toBe('书 book Book')
  await click('关闭查找')
  expect(view.dom.querySelector('.cm-searchMatch')).toBeNull()
  await click('专注写作 ⇧⌘F')
  expect(document.querySelector('.workspace.focused')).toBeTruthy()
  expect(document.querySelector('#writing-assistant')?.hasAttribute('hidden')).toBe(true)
  act(() => { view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.workspace.focused')).toBeNull()
  expect(document.querySelector('#writing-assistant')?.hasAttribute('hidden')).toBe(false)
  expect(editor()).toBe(view)
  await click('保存文稿 ⌘S')
  expect(invoke).toHaveBeenCalledWith('save_doc', expect.objectContaining({ text: '书 book Book', asCopy: false }))
  expect(document.querySelector('.file-status')?.textContent).toContain('已保存')
})
