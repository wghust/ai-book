// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { BookHome } from '../src/BookHome'
import { coverSource, coverSvg, uploadedCover } from '../src/cover'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))

test('the shelf only uses the active room of the requested book', () => {
  const root = '/长夜'
  const project = JSON.stringify([root, null])
  const scope = 'book.room.' + JSON.stringify([project,'group'])
  localStorage.setItem(scope, JSON.stringify({ items:[{ key:'old' }, { key:'new' }], active:'new' }))
  localStorage.setItem('new', JSON.stringify({ messages: [
    ...Array.from({length:20}, (_,i) => ({role:'user', text:'场景' + i})),
    {role:'assistant', text:'未完成', interrupted:true},
  ] }))
  localStorage.setItem('old', JSON.stringify({messages:[{role:'user', text:'旧对话'}]}))
  const {history} = coverSource(root)
  expect(history).toHaveLength(16)
  expect(history[0].text).toBe('场景4')
  expect(history.at(-1)?.text).toBe('场景19')
  expect(coverSource('/其他书').history).toEqual([])
})

test('cover markup is rebuilt as a bounded, script-free image', () => {
  const svg = decodeURIComponent(coverSvg('<svg onload="abc"><text x="400" onclick="oops">山海</text></svg>'))
  expect(svg).toContain('山海')
  expect(svg).not.toMatch(/onclick|onload/)
  for (const content of ['<script>bad</script>', '<image href="file:///tmp"/>', '<path fill="url(https://example.org/paint)"/>']) {
    expect(() => coverSvg('<svg>' + content + '</svg>')).toThrow()
  }
  expect(() => uploadedCover(new File(['hi'], 'file.txt', {type:'text/plain'}))).toThrow()
})

test('local runner uses the selected conversation, previews before saving and allows exclusion', async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true})
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const runtime = { name:'个人 Codex', id:'local', kind:'codex' as const, executable:'/bin/local', enabled:true, override_path:null }
  const image = 'data:image/jpeg;base64,preview'
  const drawImage = vi.fn()
  vi.stubGlobal('Image', class { naturalWidth = 800; naturalHeight = 1200; decode() {return Promise.resolve()} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({drawImage,fillRect:vi.fn()} as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(image)
  localStorage.setItem('active', JSON.stringify({ messages: [{role:'user',text:'城市夜雨'}] }))
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === 'run_agent') return { text: '<svg><rect width="800" height="1200"/></svg>' }
    return null
  })
  const click = (name:string) => act(async () => {
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === name)!.click()
  })
  try {
    await act(async () => root.render(<BookHome root="/夜雨" active session={{root:'/夜雨',key:'active',runtime:'local',name:'作者',model:'chosen'}}
      runtimes={{rows:[runtime],command:vi.fn(),busy:false,error:''}} close={vi.fn()} library={vi.fn()} edit={vi.fn()} newWindow={vi.fn()}/>))
    await click('生成封面')
    expect(invoke).toHaveBeenCalledWith('run_agent', expect.objectContaining({
      agent:'local', root:'/夜雨', context:expect.objectContaining({
        cover:true, direct:false, whole:false, model:'chosen', history:[{role:'user',text:'城市夜雨'}],
        request:expect.stringContaining('《夜雨》'),
      }),
    }))
    expect(drawImage).toHaveBeenCalledTimes(1)
    const file = new File(['bytes'], 'cover.png', {type:'image/png'})
    expect(await uploadedCover(file)).toBe(image)
    expect(drawImage).toHaveBeenCalledTimes(2)
    expect(host.querySelector('img')?.src).toBe(image)
    expect(invoke).not.toHaveBeenCalledWith('save_cover', expect.anything())
    await click('保存封面')
    expect(invoke).toHaveBeenCalledWith('save_cover', {root:'/夜雨',image})
    act(() => host.querySelector<HTMLInputElement>('[type=checkbox]')!.click())
    await click('重新生成')
    expect(invoke).toHaveBeenLastCalledWith('run_agent', expect.objectContaining({context:expect.objectContaining({history:[]})}))
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
