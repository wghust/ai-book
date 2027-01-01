// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { BotManager, useWritingBots, type Bots } from '../src/WritingBots'
import type { RuntimeStore } from '../src/Runtimes'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const store: RuntimeStore = {
  rows: [
    {
      id: 'writer',
      name: 'Codex',
      kind: 'codex',
      enabled: true,
      executable: '/test/codex',
      override_path: null,
    },
  ],
  busy: false,
  error: '',
  command: vi.fn(),
}
let state: Bots
function Host({ project }: { project: string }) {
  state = useWritingBots(project)
  return <BotManager bots={state} runtimes={store} close={() => {}} />
}
let host: HTMLDivElement
let ui: ReturnType<typeof createRoot>
const render = (project = '/book') => act(async () => ui.render(<Host key={project} project={project} />))
const control = (label: string) => host.querySelector<HTMLElement>('[aria-label="' + label + '"]')!
const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)!
const click = (el: HTMLElement) => act(async () => el.click())
const set = (el: HTMLElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  vi.mocked(invoke).mockClear()
  host = document.createElement('div')
  document.body.append(host)
  ui = createRoot(host)
})
afterEach(() => {
  act(() => ui.unmount())
  host.remove()
  vi.restoreAllMocks()
})
test('old projects retain their roster order; adding a member never changes a second group', async () => {
  localStorage.setItem(
    'book.writing-bots',
    JSON.stringify([{ id: 'old', name: '旧成员', prompt: '提纲', intro: '', starter: '' }]),
  )
  localStorage.setItem(
    'book.project-bots."/book"',
    JSON.stringify({ enabled: ['old', 'story'], active: 'old' }),
  )
  await render()
  expect(state.enabled.map((b) => b.id)).toEqual(['old', 'story'])
  await click(control('移出 旧成员'))
  await click(control('加入 旧成员'))
  expect(state.enabled.map((b) => b.id)).toEqual(['story', 'old'])
  await click(button('＋ 新建 Bot'))
  const field = host.querySelector<HTMLElement>('.bot-form input')!
  await set(field, 'EVERYONE')
  await set(host.querySelector('textarea')!, '核对时间线')
  expect(button('保存 Bot').disabled).toBe(true)
  await set(field, '场记')
  await click(button('保存 Bot'))
  expect(state.enabled.at(-1)?.name).toBe('场记')
  await render('/other')
  expect(state.enabled).toHaveLength(4)
  expect(control('加入 场记')).toBeTruthy()
  await render()
  expect(state.enabled.map((b) => b.name)).toEqual(['剧本医生', '旧成员', '场记'])
})
test('builtins can own their model and reusable Skills, and installed Skills persist as opaque references', async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === 'local_skills') return [{ id: 'local:abcdef', name: '戏剧', description: '本机技能说明' }]
    if (cmd === 'runtime_models') return { items: [{ id: 'pick-me', name: 'pick-me' }] }
    throw Error('unexpected command')
  })
  await render()
  await click(control('编辑 剧本医生'))
  expect(invoke).not.toHaveBeenCalled()
  await set(control('Bot 运行器'), 'writer')
  await click(control('选择模型'))
  await click(button('pick-me'))
  await click(button('Skills · 0'))
  await click(control('绑定 节拍拆解'))
  await set(control('搜索 Skills'), '戏剧')
  expect(control('绑定 节拍拆解')).toBeNull()
  await click(control('绑定 戏剧'))
  await click(button('＋ 新建技能'))
  await set(host.querySelector<HTMLElement>('.bot-form input')!, '场景技巧')
  await set(host.querySelector('textarea')!, '按三段式设计场景')
  await click(button('添加到 Bot'))
  await click(button('保存 Bot'))
  expect(state.all[0]).toMatchObject({ runtime: 'writer', model: 'pick-me' })
  expect(state.all[1].runtime).toBeUndefined()
  expect(state.all[0].skills).toEqual(['beats', 'local:abcdef', state.skills.at(-1)?.id])
  expect(localStorage.getItem('book.writing-library.v2')).not.toContain('本机技能说明')
  await render('/other')
  await click(control('配置 对白教练 的 Skills'))
  await click(control('绑定 场景技巧'))
  await click(button('保存 Bot'))
  expect(state.all[2].skills).toEqual([state.skills.at(-1)?.id])
  expect(state.all[0].skills).toHaveLength(3)
  await click(control('配置 剧本医生 的 Skills'))
  await click(control('绑定 戏剧'))
  await click(button('取消'))
  expect(state.all[0].skills).toContain('local:abcdef')
})
test('importing a Markdown skill keeps only its body and binds it after saving the Bot', async () => {
  vi.mocked(invoke).mockResolvedValue([])
  await render()
  await click(control('配置 人物顾问 的 Skills'))
  const file = { name: 'SKILL.md', size: 58, text: async () => '---\nname: "人物表"\n---\n整理群像角色。' }
  const input = control('选择技能文件')
  Object.defineProperty(input, 'files', { value: [file] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click(button('添加到 Bot'))
  expect(state.skills.some((s) => s.name === '人物表')).toBe(false)
  await click(button('只看已选'))
  expect(control('绑定 节拍拆解')).toBeNull()
  expect(control('绑定 人物表')).toBeTruthy()
  await click(button('保存 Bot'))
  expect(state.skills.at(-1)).toMatchObject({ name: '人物表', prompt: '整理群像角色。' })
  expect(state.all[1].skills).toEqual([state.skills.at(-1)?.id])
})
