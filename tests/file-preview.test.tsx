// @vitest-environment jsdom
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }))

test('previewing a reference keeps the TXT buffer and prevents saving or changing Markdown mode', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // jsdom has no layout engine. CodeMirror measures text ranges after a view update.
  Object.assign(Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect(),
  })
  Object.assign(HTMLDialogElement.prototype, {
    showModal() { this.setAttribute('open', '') },
    close() { this.removeAttribute('open') },
  })
  const entries = [
    { name: '封面.PNG', directory: false, preview: 'image' },
    { name: '笔记.TXT', directory: false, preview: null },
    { name: '目录.html', directory: false, preview: 'html' },
    { name: '分镜.MOV', directory: false, preview: 'video' },
    { name: '访谈.m4a', directory: false, preview: 'audio' },
    { name: '样稿.pdf', directory: false, preview: 'pdf' },
  ]
  const saved: unknown[] = []
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case 'list_drafts': case 'runtime_list': return []
      case 'new_doc': return { id: 'empty', path: null, text: '', revision: 0 }
      case 'pick_book': return '/Book'
      case 'book_entries': return entries
      case 'file_info':
        return args && 'relative' in args ? { bytes: 4096, modified_ms: 1735693200000 }
          : { bytes: 10, modified_ms: saved.length ? 1735793200000 : 1735593200000 }
      case 'book_doc':
        expect(args).toMatchObject({ relative: '笔记.TXT' })
        return { id: 'txt', path: '/Book/笔记.TXT', text: '# 原样', revision: 0 }
      case 'book_preview': {
        const file = entries.find(e => e.name === (args as {relative:string}).relative)!
        return { kind: file.preview, url: 'book-preview://test/' + file.name }
      }
      case 'save_doc': saved.push(args); return { path: '/Book/笔记.TXT' }
    }
  })
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => { await import('../src/main') })
  async function click(label: string) {
    const button = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === label)!
    await act(async () => button.click())
  }
  await click('打开已有文件夹…')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(document.querySelector('.file-tree time')).toBeNull()
  const modified = () => document.querySelector('footer time')?.dateTime
  expect(modified()).toBe(new Date(1735593200000).toISOString())
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === 'book_entries')).toHaveLength(1)
  await click('打开当前文件所在文件夹')
  expect(invoke).toHaveBeenCalledWith('reveal_file', { id: 'txt' })
  const content = document.querySelector<HTMLElement>('[aria-label="TXT 正文"]')!
  const view = EditorView.findFromDOM(content)!
  expect(content.textContent).toBe('# 原样')
  expect(document.querySelector('.md-heading, .mode-switch')).toBeNull()
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: '**补记**' } }))
  for (const file of entries.filter(e => e.preview)) {
    await click(file.name)
    const region = document.querySelector('.file-preview')!
    const media = region.querySelector(file.preview === 'image' ? 'img' : file.preview === 'html' || file.preview === 'pdf' ? 'iframe' : file.preview!)!
    expect(media.getAttribute('src')).toContain(file.name)
    expect(modified()).toBe(new Date(1735693200000).toISOString())
    if (file.preview === 'image') {
      expect(region.querySelector('.image-tools')).toBeNull()
      await click('点击放大图片')
      const lightbox = document.querySelector<HTMLDialogElement>('body > dialog.image-lightbox')!
      expect(lightbox.open).toBe(true)
      expect(lightbox.querySelector('.image-tools')).toBeTruthy()
      expect(region.querySelector('.image-tools')).toBeNull()
      await click('收起放大预览')
      expect(document.querySelector('.image-lightbox')).toBeNull()
      expect(region.querySelector('.image-tools')).toBeNull()
      await click('打开当前文件所在文件夹')
      expect(invoke).toHaveBeenCalledWith('reveal_file', { root: '/Book', relative: file.name })
    }
    if (file.preview === 'video' || file.preview === 'audio') {
      expect(media.hasAttribute('controls')).toBe(true)
      expect(media.hasAttribute('autoplay')).toBe(true)
    }
    if (file.preview === 'html') expect(media.getAttribute('sandbox')).toBe('allow-same-origin')
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="保存文稿 ⌘S"]')?.disabled).toBe(true)
    const route = vi.mocked(listen).mock.calls.find(([event]) => event === 'action')![1]
    act(() => route({event:'action',id:0,payload:'save'}))
    expect(saved).toHaveLength(0)
  }
  await click('返回文稿')
  expect(document.querySelector('[aria-label="TXT 正文"]')).toBe(content)
  await click('保存文稿 ⌘S')
  expect(modified()).toBe(new Date(1735793200000).toISOString())
  expect(saved).toEqual([expect.objectContaining({ id:'txt', text:'# 原样**补记**' })])
})
