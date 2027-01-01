// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    if (command === 'list_drafts') return []
    if (command === 'runtime_list') return []
    if (command === 'pick_book') return '/books/winter'
    if (command === 'book_entries') return [{name:'计划.md',directory:false}]
    if (command === 'file_info') return { bytes: 6, modified_ms: 1735593200000 }
    if (command === 'book_doc') return {id:'winter',path:'/books/winter/计划.md',text:'正文',revision:0}
    return { id:'blank',path:null,text:'',revision:0 }
  },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setTitle: async () => {} }),
}))
vi.mock('../src/editor/Editor', () => ({
  Editor: () => <textarea aria-label="Markdown 正文" defaultValue="正文"/>,
}))

test('closing and reopening find removes its controls and keeps the same editor', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => { await import('../src/main') })
  const open = [...document.querySelectorAll('button')].find(btn=>btn.textContent==='打开已有文件夹…')!
  await act(async () => open.click())
  await act(async () => { await vi.dynamicImportSettled() })
  expect(document.querySelector('[aria-label="AI 对话"]')).toBeTruthy()
  const editor = document.querySelector('textarea')!
  editor.value = '选区和编辑历史属于同一个编辑器'
  function click(label: string) {
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!.click())
  }
  for (let i = 0; i < 2; i++) {
    click('查找 ⌘F')
    await act(async () => { await vi.dynamicImportSettled() })
    expect(document.querySelectorAll('input[aria-label="查找文本"]')).toHaveLength(1)
    click('关闭查找')
    expect(document.querySelector('input[aria-label="查找文本"]')).toBeNull()
    expect(document.querySelector('textarea')).toBe(editor)
  }
})
