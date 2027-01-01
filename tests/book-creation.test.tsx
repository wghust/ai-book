// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }))
vi.mock('../src/editor/Editor', () => ({ Editor: () => <textarea aria-label="Markdown 正文" /> }))

test('creates inside the displayed folder and keeps IME, cancellation, collisions and retries local to the row', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const root = '/Book'
  const contents: Record<string, { name: string; directory: boolean }[]> = {
    '': [{ name: '研究', directory: true }],
    研究: [],
  }
  const opened: string[] = []
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    const { relative, name, newName } = (args ?? {}) as Record<string, string>
    switch (cmd) {
      case 'list_drafts':
      case 'runtime_list':
        return []
      case 'pick_book':
        return root
      case 'book_entries':
        return [...contents[relative]]
      case 'new_doc':
        return { id: 'blank', path: null, text: '', revision: 0 }
      case 'book_folder':
        contents[relative].push({ name, directory: true })
        contents[relative + '/' + name] = []
        return
      case 'book_doc': {
        if (newName === '被占用') throw Error('此位置已有同名项目，请换个名称')
        const path = root + '/' + relative + '/' + newName + '.md'
        opened.push(path)
        contents[relative].push({ name: newName + '.md', directory: false })
        return { id: path, path, text: '', revision: 0 }
      }
    }
  })
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => {
    await import('../src/main')
  })
  const button = (label: string) =>
    Array.from(document.querySelectorAll('button')).find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent) === label,
    )!
  const click = (label: string) => act(async () => button(label).click())
  const input = () => document.querySelector<HTMLInputElement>('.name-field input')!
  const type = (name: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), name)
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
  const key = (key: string, isComposing = false) =>
    act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true }))
    })
  await click('打开已有文件夹…')
  await act(async () => { await vi.dynamicImportSettled() })
  await click('研究')
  await click('新建文件夹')
  expect(input().closest('ul')?.parentElement?.textContent).toContain('研究')
  expect(document.activeElement).toBe(input())
  await type('访谈')
  await key('Enter', true)
  expect(contents['研究']).toHaveLength(0)
  await key('Enter')
  expect(contents['研究']).toEqual([{ name: '访谈', directory: true }])
  expect(button('折叠 访谈')).toBeDefined()
  await click('新建文稿')
  await type('取消的文稿')
  await key('Escape')
  expect(opened).toHaveLength(0)
  expect(input()).toBeNull()
  await click('新建文稿')
  await type('无效/名称')
  await key('Enter')
  expect(input().getAttribute('aria-invalid')).toBe('true')
  await type('被占用')
  await key('Enter')
  expect(input().value).toBe('被占用')
  expect(document.getElementById('entry-error')?.textContent).toContain('同名')
  await type('提纲')
  await key('Enter')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(opened).toEqual(['/Book/研究/访谈/提纲.md'])
  expect(button('提纲.md').getAttribute('aria-current')).toBe('page')
  await click('书籍根目录')
  await click('新建文稿')
  expect(input().closest('ul')?.parentElement?.className).toBe('book-files')
})
