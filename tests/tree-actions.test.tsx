// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }))
vi.mock('../src/editor/Editor', () => ({ Editor: (p: {initial:string;onEdit:(s:string)=>void}) =>
  <textarea defaultValue={p.initial} onChange={e => p.onEdit(e.target.value)} /> }))

test('tree actions target the clicked row, follow renamed parents and protect dirty documents and book switches', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(HTMLDialogElement.prototype, {
    showModal() { this.setAttribute('open','') }, close() { this.removeAttribute('open') }
  })
  let folder = '章节', trashed = false, saved = '原文'
  vi.mocked(invoke).mockImplementation(async (cmd, a) => {
    const { root, relative, name, text } = (a ?? {}) as Record<string,string>
    switch(cmd) {
      case 'list_drafts': case 'runtime_list': return []
      case 'recent_books': return ['/另一本']
      case 'pick_book': return '/初稿'
      case 'reopen_book': return root
      case 'new_doc': return {id:'blank',path:null,text:'',revision:0}
      case 'book_entries': return root === '/另一本' || trashed ? [] :
        relative === '' ? [{name:folder,directory:true}] : [{name:'正文.txt',directory:false}]
      case 'book_doc': return {id:root+'/'+relative,path:root+'/'+relative,text:saved,revision:0}
      case 'file_info': return {bytes:3,modified_ms:0}
      case 'rename_entry': folder = name; return {name,directory:true}
      case 'trash_entry': trashed = true; return
      case 'save_doc': saved = text; return {path:'/初稿/'+folder+'/正文.txt'}
    }
  })
  document.body.innerHTML='<div id="root"></div>'
  await act(async()=>{ await import('../src/main') })
  const btn=(label:string)=>Array.from(document.querySelectorAll('button')).find(b=>(b.getAttribute('aria-label')??b.textContent)===label)!
  const click=(s:string)=>act(async()=>btn(s).click())
  const context=(s:string)=>act(async()=>{btn(s).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))})
  const input=(el:HTMLInputElement|HTMLTextAreaElement,value:string)=>act(async()=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value)
    el.dispatchEvent(new Event('input',{bubbles:true}))
  })
  const switchBook=()=>act(async()=>{
    const select=document.querySelector<HTMLSelectElement>('.book-picker select')!
    select.value='/另一本'; select.dispatchEvent(new Event('change',{bubbles:true}))
  })
  expect(document.querySelector('.welcome .book-picker')?.textContent).toContain('另一本')
  await click('打开已有文件夹…'); await click('章节'); await click('正文.txt')
  await act(async () => { await vi.dynamicImportSettled() })
  await context('章节'); await click('打开所在文件夹')
  expect(invoke).toHaveBeenCalledWith('reveal_file',{root:'/初稿',relative:'章节'})
  await click('打开当前文件所在文件夹')
  expect(invoke).toHaveBeenCalledWith('reveal_file',{id:'/初稿/章节/正文.txt'})
  await input(document.querySelector('main textarea')!, '修改后的正文')
  await switchBook(); await click('取消')
  expect(invoke).not.toHaveBeenCalledWith('reopen_book',expect.anything())
  await context('章节'); await click('重命名…')
  await input(document.querySelector('.rename-dialog input')!,'终稿')
  await click('重命名'); await click('保存')
  expect(saved).toBe('修改后的正文')
  expect(document.querySelector('.filename')?.getAttribute('title')).toBe('/初稿/终稿/正文.txt')
  await context('终稿'); await click('移到废纸篓…'); await click('取消')
  expect(trashed).toBe(false)
  await context('终稿'); await click('移到废纸篓…'); await click('移到废纸篓')
  expect(trashed).toBe(true)
  expect(btn('打开当前文件所在文件夹').disabled).toBe(true)
  await switchBook()
  expect(invoke).toHaveBeenCalledWith('reopen_book',{root:'/另一本'})
  expect(document.querySelector<HTMLSelectElement>('aside .book-picker select')!.value).toBe('/另一本')
})
