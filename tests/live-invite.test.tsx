// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { ChatPanel } from '../src/ChatPanel'
import type { Runtime } from '../src/Runtimes'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
type Request = { request: string; history: unknown[]; bot: string }
const profile: Runtime = {
  id: 'test',
  kind: 'codex',
  name: 'Test',
  enabled: true,
  executable: '/mock',
  override_path: null,
}
const answer = (text: string) => ({ text, coverage: { complete: {}, excerpts: [], skipped: [] } })
const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
const calls: Request[] = []
let finish: () => void
const byLabel = (name: string) => host.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((el) => el.textContent?.trim() === name)!
const click = (name: string) =>
  act(async () => {
    ;(byLabel(name) || button(name)).click()
  })
const input = () => host.querySelector<HTMLTextAreaElement>('[aria-label="给 AI 的写作要求"]')!
const fill = (el: HTMLElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const send = async (text: string) => {
  await fill(input(), text)
  await click('发送')
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  localStorage.setItem('book.project-bots."/project"', JSON.stringify({ enabled: ['story', 'voice'] }))
  calls.length = 0
  vi.mocked(invoke)
    .mockClear()
    .mockImplementation(async (cmd, args) => {
      if (cmd === 'run_agent') {
        calls.push((args as unknown as { context: Request }).context)
        if (calls.length === 1)
          return new Promise((resolve) => {
            finish = () => resolve(answer('本轮开始'))
          })
        return answer('继续')
      }
    })
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render(
      <ChatPanel
        root="/project"
        path={null}
        documentId="id"
        view={null}
        disabled={false}
        hidden={false}
        applyEdit={vi.fn()}
        openFile={vi.fn()}
        refreshFiles={vi.fn()}
        runtimes={{ busy: false, error: '', command: vi.fn(), rows: [profile] }}
      />,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

test('live group invites preserve the current send and become speakers on the following turn', async () => {
  await fill(input(), '@所有人 讨论分场')
  await click('邀请与管理成员')
  await click('完成')
  expect(input().value).toBe('@所有人 讨论分场')
  await click('发送')
  expect(calls).toHaveLength(1)
  const current = input()
  expect(byLabel('邀请与管理成员').disabled).toBe(false)
  await click('邀请与管理成员')
  expect(host.textContent).toContain('下一轮')
  expect(byLabel('移出 剧本医生').disabled).toBe(true)
  expect(byLabel('编辑 剧本医生').disabled).toBe(true)
  await click('加入 人物顾问')
  expect(byLabel('私聊 人物顾问')).toBeTruthy()
  await click('＋ 新建 Bot')
  await fill(host.querySelector('.bot-form input')!, '场记')
  await fill(host.querySelector('.bot-form textarea')!, '记录每一场。')
  await click('保存 Bot')
  await click('完成')
  expect(byLabel('私聊 场记')).toBeTruthy()
  expect(input()).toBe(current)
  expect(calls).toHaveLength(1)
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'cancel_agent')).toBe(false)
  await act(async () => finish())
  expect(calls).toHaveLength(2)
  expect(calls[1].bot).not.toContain('人物顾问')
  expect(host.textContent).toContain('本轮开始')
  await send('@所有人 继续')
  expect(calls.slice(2).map((c) => c.bot.split('：')[0])).toEqual([
    '剧本医生',
    '对白教练',
    '人物顾问',
    '场记',
  ])
})

test('inviting from an active DM leaves private history and the current speaker in that DM', async () => {
  await click('私聊 剧本医生')
  await send('私聊剧透')
  await click('邀请到写作群')
  expect(host.textContent).toContain('不会转发')
  await click('加入 连续性审校')
  await click('完成')
  expect(byLabel('返回写作群')).toBeTruthy()
  await act(async () => finish())
  expect(calls).toHaveLength(1)
  expect(host.textContent).toContain('本轮开始')
  await click('返回写作群')
  expect(byLabel('私聊 连续性审校')).toBeTruthy()
  expect(host.textContent).not.toContain('私聊剧透')
  await send('@连续性审校 看看时间线')
  expect(calls[1].history).toEqual([])
  expect(calls[1].bot).toContain('连续性审校')
})
