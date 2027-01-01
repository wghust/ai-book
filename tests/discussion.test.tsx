// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { ChatPanel } from '../src/ChatPanel'
import type { Runtime } from '../src/Runtimes'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
const profiles: Runtime[] = ['codex', 'claude'].map((id) => ({
  id,
  kind: id as Runtime['kind'],
  name: id,
  enabled: true,
  override_path: null,
  executable: '/bin/' + id,
}))
type Call = {
  agent: string
  context: {
    request: string
    bot: string
    history: { role: string; text: string }[]
    model: string
    direct: boolean
  }
}
const calls: Call[] = []
const answers: string[] = []
const reply = (text: string) => ({ text, coverage: { complete: {}, skipped: [], excerpts: [] } })
const element = (label: string) => host.querySelector<HTMLElement>('[aria-label="' + label + '"]')!
const button = (title: string) => [...host.querySelectorAll('button')].find((el) => el.textContent === title)!
const click = (label: string) =>
  act(async () => {
    ;(element(label) || button(label)).click()
  })
const type = async (label: string, text: string) =>
  act(async () => {
    const el = element(label)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
const input = '给 AI 的写作要求'
async function send(text: string) {
  await type(input, text)
  await click('发送')
}
let state: EditorState
const show = (dir = '/书稿') =>
  act(async () => {
    const view = {
      focus: vi.fn(),
      get state() {
        return state
      },
      dispatch(change: TransactionSpec) {
        state = state.update(change).state
      },
    } as EditorView
    root.render(
      <ChatPanel
        key={dir}
        root={dir}
        path={dir + '/场次.md'}
        documentId="test"
        view={view}
        disabled={false}
        hidden={false}
        applyEdit={async (_i, _p, _o, edit) => edit()}
        openFile={vi.fn()}
        refreshFiles={vi.fn()}
        runtimes={{ rows: profiles, busy: false, error: '', command: vi.fn() }}
      />,
    )
  })
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  calls.length = 0
  answers.length = 0
  state = EditorState.create({ doc: '初稿' })
  document.body.append(host)
  root = createRoot(host)
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === 'run_agent') {
      calls.push(args as unknown as Call)
      return reply(answers.shift() ?? '建议')
    }
    if (cmd === 'read_local_skills') return [{ id: 'local:test', name: '节奏', prompt: '用动作制造停顿' }]
    if (cmd === 'manuscript_files') return ['场次.md']
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

test('members use real separate turns with skill and model overrides, and can pass a question back', async () => {
  localStorage.setItem(
    'book.writing-library.v2',
    JSON.stringify({
      bots: [
        {
          id: 'voice',
          name: '对白教练',
          intro: '改对白',
          prompt: '用台词写作',
          starter: '',
          skills: ['local:test', 'subtext'],
          runtime: 'claude',
          model: 'model-voice',
        },
      ],
      skills: [],
    }),
  )
  answers.push(
    '请对白教练解释第一场。\n:::handoff 3',
    '我建议停一拍。\n:::handoff 1',
    '同意，修改此处。\n:::handoff 2',
  )
  await show()
  await send('开场节奏怎么调？')
  expect(calls.map((c) => c.agent)).toEqual(['codex', 'claude', 'codex'])
  expect(calls[1].context.model).toBe('model-voice')
  expect(calls[1].context.bot).toContain('用动作制造停顿')
  expect(calls[1].context.bot).toContain('潜台词分析')
  expect(calls[2].context.bot).not.toContain('用动作制造停顿')
  expect(calls[1].context.history[0].text).toContain('请对白教练解释第一场。')
  expect(calls[2].context.history[1].text).toContain('我建议停一拍。')
  expect(host.querySelectorAll('.message.assistant')).toHaveLength(3)
  expect(host.textContent).not.toContain(':::handoff')
  expect(host.textContent).toContain('交给 对白教练')
  await click('回复 对白教练')
  await send('这一拍留多久？')
  expect(calls).toHaveLength(4)
  expect(calls[3].agent).toBe('claude')
  expect(calls[3].context.bot).toContain('我建议停一拍。')
})
test('ordered addresses, all members and private transcripts stay separate across room switches', async () => {
  await show()
  await send('@连续性审校 @剧本医生 核对大纲')
  expect(calls.map((c) => c.context.bot.split('：')[0])).toEqual(['连续性审校', '剧本医生'])
  await type(input, '群聊草稿')
  await click('私聊 剧本医生')
  expect((element(input) as HTMLTextAreaElement).value).toBe('')
  expect(host.querySelectorAll('article.message')).toHaveLength(0)
  await send('只在私聊里提的反转')
  expect(calls[2].context.history).toEqual([])
  await type(input, '独立草稿')
  await click('返回写作群')
  expect((element(input) as HTMLTextAreaElement).value).toBe('群聊草稿')
  await send('@所有人 看看还有什么问题')
  expect(calls).toHaveLength(7)
  expect(JSON.stringify(calls.slice(3))).not.toContain('只在私聊里提的反转')
  await click('私聊 人物顾问')
  expect(host.textContent).not.toContain('只在私聊里提的反转')
  await click('返回写作群')
  await click('私聊 剧本医生')
  expect((element(input) as HTMLTextAreaElement).value).toBe('独立草稿')
  expect(host.textContent).toContain('只在私聊里提的反转')
  await show('/另一本')
  expect(host.querySelectorAll('article.message')).toHaveLength(0)
})
test('group edits are competing proposals, no write before confirmation or after another edit', async () => {
  await show()
  await click('提议改稿')
  answers.push('改法 A\n:::book-edit\n一稿\n:::book-end', '改法 B\n:::book-edit\n二稿\n:::book-end')
  await send('@剧本医生 @人物顾问 各改一版')
  expect(state.doc.toString()).toBe('初稿')
  await vi.waitFor(() => expect(button('采用并保存修改')?.disabled).toBe(false))
  expect(calls[1].context.history[0].text).toContain('一稿')
  await click('采用并保存修改')
  await vi.waitFor(() => expect(state.doc.toString()).toBe('一稿'))
  await vi.waitFor(() => expect(button('采用并保存修改')?.disabled).toBe(false))
  await click('采用并保存修改')
  expect(state.doc.toString()).toBe('一稿')
  await vi.waitFor(() => expect(host.textContent).toContain('原文已变化'))
})
test('stop cancels pending participants, leaving completed replies intact', async () => {
  let reject: (e: Error) => void
  let count = 0
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === 'run_agent') {
      if (++count === 1) return reply('保留第一位的意见')
      return new Promise((_, fail) => {
        reject = fail
      })
    }
    if (cmd === 'cancel_agent') reject(Error('已停止生成'))
  })
  await show()
  await type('讨论方式', 'round')
  await send('请按顺序讨论')
  expect(count).toBe(2)
  await click('停止')
  expect(count).toBe(2)
  expect(host.textContent).toContain('保留第一位的意见')
  expect(host.textContent).toContain('已停止生成')
  await click('私聊 剧本医生')
  await click('返回写作群')
  expect(host.textContent).toContain('保留第一位的意见')
})

test('Codex phases, retry and public summary are visible, never inserted or sent as history', async () => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0))
  vi.stubGlobal('cancelAnimationFrame', (n: number) => window.clearTimeout(n))
  let push!: (kind: string, text: string) => void
  let done!: () => void
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd !== 'run_agent') return
    const call = args as unknown as Call & { onDelta: { onmessage: (value: unknown) => void } }
    calls.push(call)
    if (calls.length > 1) return reply('收到')
    push = (kind, text) => call.onDelta.onmessage({ kind, text })
    return new Promise((resolve) => {
      done = () => resolve(reply(':::book-focus 聚焦反转\n\n她拿起纸船。'))
    })
  })
  await show()
  const flush = () => new Promise<void>((resolve) => window.setTimeout(resolve, 10))
  const sendControl = element('发送')
  await send('@剧本医生 审阅 @「分场/备份/旧站台.md」')
  expect(element('停止')).not.toBe(sendControl)
  await act(async () => {
    sendControl.click()
    element('停止').dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true }))
  })
  expect(element('停止')).toBeTruthy()
  expect(vi.mocked(invoke).mock.calls.some(([cmd, args]) =>
    cmd === 'cancel_agent' && (args as { id: string }).id === (calls[0] as unknown as { id: string }).id
  )).toBe(false)
  await act(async () => {
    push('context', '全文 8 篇 · 重点引用 1 篇')
    push('model', '本机模型')
    push('retry', '临时断线')
    await flush()
  })
  expect(host.textContent).toContain('正在重试')
  expect(host.textContent).toContain('临时断线')
  await act(async () => {
    push('stage', '思考中')
    push('summary', '检查')
    push('summary', '邮戳')
    push('note', '阅读纸船段落')
    await flush()
  })
  expect(host.textContent).toContain('思考中')
  expect(host.textContent).toContain('本机模型')
  expect(host.textContent).toContain('重点引用 1 篇')
  expect(host.textContent).toContain('检查邮戳')
  expect(host.textContent).not.toContain('临时断线')
  await act(async () => {
    push('delta', ':::book-focus 聚焦反转\n\n她拿')
    await flush()
  })
  expect(host.textContent).toContain('审阅重点')
  expect(host.textContent).toContain('聚焦反转')
  expect(host.querySelector('article.assistant .message-text')?.textContent).toBe('她拿')
  expect(host.textContent).not.toContain(':::book-focus')
  await act(async () => done())
  await act(async () => host.querySelector<HTMLButtonElement>('.run-toggle')!.click())
  expect(host.textContent).toContain('检查邮戳')
  await click('插入光标处')
  expect(state.doc.toString()).toBe('她拿起纸船。初稿')
  await send('@剧本医生 继续')
  const history = JSON.stringify(calls[1].context.history)
  expect(history).toContain('她拿起纸船。')
  expect(history).not.toMatch(/检查邮戳|阅读纸船段落|聚焦反转|:::book-focus/)
})

test('startup stall restores the request and retry ignores late results', async () => {
  vi.useFakeTimers()
  try {
    await show()
    let late!: () => void
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd !== 'run_agent') return
      calls.push(args as unknown as Call)
      if (calls.length > 1) return reply('重试成功')
      return new Promise((resolve) => {
        late = () => resolve(reply('迟到的结果'))
      })
    })
    await send('@剧本医生 审稿')
    await act(async () => vi.advanceTimersByTimeAsync(30_010))
    expect(host.textContent).toContain('准备文稿超时')
    expect((element(input) as HTMLTextAreaElement).value).toBe('@剧本医生 审稿')
    expect(invoke).toHaveBeenCalledWith('cancel_agent', expect.objectContaining({id:expect.any(String)}))
    await click('重试')
    await act(async () => late())
    expect(calls[1].context.history).toEqual([])
    expect(host.textContent).toContain('重试成功')
    expect(host.textContent).not.toContain('迟到的结果')
  } finally {
    vi.useRealTimers()
  }
})
