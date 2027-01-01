// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label:'book-second',setTitle:async () => {} }) }))

test('a secondary window opens the requested book, quotes the original range, and closes independently', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true})
  Object.assign(HTMLDialogElement.prototype, {showModal() {this.setAttribute('open','')},close() {this.removeAttribute('open')}})
  Object.assign(Range.prototype, {getClientRects:() => [], getBoundingClientRect:() => new DOMRect()})
  const root = '/秋山'
  localStorage.setItem('book.room-active.' + JSON.stringify([root,null]),'general')
  vi.mocked(invoke).mockImplementation(async cmd => {
    switch(cmd) {
      case 'list_drafts': return []
      case 'runtime_list': return [{id:'codex',kind:'codex',name:'Codex',enabled:true,executable:'/bin/test'}]
      case 'recent_books': return [root]
      case 'new_doc': return {id:'blank',path:null,text:'',revision:0}
      case 'launch_book': case 'reopen_book': return root
      case 'book_entries': return [{name:'第一章.md', directory:false}]
      case 'book_doc': return {id:'doc', path:root + '/第一章.md',text:'远山隐入云中。',revision:0}
      case 'file_info': return {bytes:20}
      case 'run_agent': return {text:'没入',coverage:{complete:{},excerpts:[],skipped:[]}}
    }
  })
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => { await import('../src/main') })
  await act(async () => { await vi.dynamicImportSettled() })
  expect(listen).toHaveBeenCalledWith('action',expect.any(Function),{target:'book-second'})
  expect(invoke).toHaveBeenCalledWith('reopen_book',{root})
  const click = (s:string) => act(async () => {
    Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') || b.textContent) === s)!.click()
  })
  const view = EditorView.findFromDOM(document.querySelector('.cm-content')!)!
  await click('收起 AI 对话')
  act(() => view.dispatch({selection:{anchor:2,head:4}}))
  await click('插入到对话')
  expect(document.querySelector('.pinned-passage')?.textContent).toContain('隐入')
  const field = document.querySelector('textarea')!
  expect(document.activeElement).toBe(field)
  act(() => view.dispatch({selection:{anchor:0}}))
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'换个动词')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await click('发送')
  expect(invoke).toHaveBeenCalledWith('run_agent',expect.objectContaining({
    context:expect.objectContaining({selection:'隐入',request:'换个动词',direct:false,revise_selection:true}),
  }))
  expect(view.state.doc.toString()).toBe('远山隐入云中。')
  await click('替换原段落')
  expect(view.state.doc.toString()).toBe('远山没入云中。')
  act(() => { undo(view) })
  expect(view.state.doc.toString()).toBe('远山隐入云中。')
  const action = vi.mocked(listen).mock.calls[0][1]
  await act(async () => { action({payload:'copyFile'} as never) })
  expect(invoke).toHaveBeenCalledWith('copy_entry',{id:'doc'})
  await click('第一章.md 的操作')
  await click('拷贝')
  expect(invoke).toHaveBeenCalledWith('copy_entry',{root,relative:'第一章.md'})
  await click('第一章.md 的操作')
  await click('制作副本')
  expect(invoke).toHaveBeenCalledWith('duplicate_entry',{root,relative:'第一章.md'})
  await click('书籍主页')
  await click('返回书架')
  await click('在新窗口打开 秋山')
  expect(invoke).toHaveBeenCalledWith('new_window',{root})
  await click('返回文稿')
  expect(EditorView.findFromDOM(document.querySelector('.cm-content')!)).toBe(view)
  await act(async () => { action({payload:'close'} as never) })
  expect(invoke).not.toHaveBeenCalledWith('finish_exit', expect.anything())
  await click('放弃修改')
  expect(invoke).toHaveBeenCalledWith('finish_exit',{quit:false})
})
