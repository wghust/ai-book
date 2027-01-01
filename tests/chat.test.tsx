// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { invoke } from '@tauri-apps/api/core'
import { ChatPane } from '../src/ChatPane'
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage?: (text: string) => void
  },
}))
test('review, insert, refine, and refuse a stale replacement', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let state = EditorState.create({ doc: '标题\n' })
  const view = {
    get state() {
      return state
    },
    dispatch(tr: TransactionSpec) {
      state = state.update(tr).state
    },
    focus() {},
  }
  let iteration = 0
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'run_agent') {
      const { context } = args as { context: { history: unknown[]; selection: string } }
      if (iteration++) {
        expect(context.selection).toBe('第一版')
        expect(context.history).toHaveLength(2)
        return {text:'第二版',coverage:{complete:{},excerpts:[],skipped:[]}}
      }
      return {text:'第一版',coverage:{complete:{},excerpts:[],skipped:[]}}
    }
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <ChatPane
        documentId="session"
        applyEdit={vi.fn()}
        refreshFiles={vi.fn()}
        openFile={vi.fn()}
        root="/book"
        path="/book/test.md"
        agent="codex"
        view={view as EditorView}
        onBusy={() => {}}
        agentName="Test CLI"
        sessionKey="test-chat"
        disabled={false}
        hidden={false}
      />,
    ),
  )
  async function click(label: string) {
    await act(async () =>
      [...host.querySelectorAll('button')]
        .find((b) => (b.getAttribute('aria-label') || b.textContent) === label)!
        .click(),
    )
  }
  async function send(text: string) {
    const field = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('发送')
  }
  await send('写一个开头')
  expect(state.doc.toString()).toBe('标题\n')
  await click('插入光标处')
  expect(state.doc.toString()).toBe('第一版标题\n')
  await send('把它写得简练一些')
  expect(state.doc.toString()).toBe('第一版标题\n')
  view.dispatch({ changes: { from: 0, to: 3, insert: '我改过' } })
  await click('替换原段落')
  expect(host.querySelector('[role=alert]')?.textContent).toContain('原段落已变化')
  expect(state.doc.toString()).toBe('我改过标题\n')
  view.dispatch({ changes: { from: 0, to: 3, insert: '第一版' } })
  await click('替换原段落')
  expect(state.doc.toString()).toBe('第二版标题\n')
  act(() => root.unmount())
  host.remove()
})

test('an empty book streams a reply before completion and stop preserves it without writing a file', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0))
  vi.stubGlobal('cancelAnimationFrame', (n: number) => window.clearTimeout(n))
  let reject!: (why: Error) => void
  let stream!: { onmessage: (delta: string) => void }
  const calls = vi.mocked(invoke)
  calls.mockClear()
  calls.mockImplementation(async (command, args) => {
    if (command === 'run_agent') {
      stream = (args as unknown as { onDelta: typeof stream }).onDelta
      return new Promise((_, fail) => {
        reject = fail
      })
    }
    if (command === 'cancel_agent') reject(Error('已停止生成'))
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(
        <ChatPane
          root="/empty"
          path={null}
          agent="claude"
          view={null}
          onBusy={() => {}}
          agentName="Test CLI"
          sessionKey="empty-book-chat"
          disabled={false}
          hidden={false}
          documentId=""
          applyEdit={vi.fn()}
          openFile={vi.fn()}
          refreshFiles={vi.fn()}
        />,
      ),
    )
    const field = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '创建计划.md')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const click = async (label: string) =>
      act(async () =>
        [...host.querySelectorAll('button')]
          .find((b) => (b.getAttribute('aria-label') || b.textContent) === label)!
          .click(),
      )
    await click('发送')
    await act(async () => {
      stream.onmessage('正在整理。\n:::book-create 计划.md\n')
      stream.onmessage('第一部分')
      await new Promise((r) => setTimeout(r, 8))
    })
    expect(host.querySelector('.assistant .message-text')?.textContent).toContain('第一部分')
    await click('停止')
    expect(host.textContent).toContain('第一部分')
    expect(host.textContent).toContain('未完成')
    expect(calls.mock.calls.some(([cmd]) => cmd === 'create_agent_markdown')).toBe(false)
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

test('another window can refresh a conversation without overwriting an in-flight reply', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT:true })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const key = 'shared-room'
  let reply!: (answer: unknown) => void
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === 'run_agent') return new Promise(resolve => { reply = resolve })
  })
  function receive(text: string) {
    localStorage.setItem(key, JSON.stringify({ messages:[{role:'user',text}] }))
    window.dispatchEvent(new StorageEvent('storage', { key }))
  }
  try {
    await act(async () => root.render(<ChatPane root="" path={null} view={null} documentId="doc"
      applyEdit={vi.fn()} refreshFiles={vi.fn()} openFile={vi.fn()} disabled={false} agent="codex"
      agentName="Test" sessionKey={key} hidden={false} onBusy={vi.fn()} />))
    const field = host.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field, '这里的草稿')
      field.dispatchEvent(new Event('input',{bubbles:true}))
      receive('另一窗口的消息')
    })
    expect(host.querySelector('.message-text')?.textContent).toBe('另一窗口的消息')
    expect(field.value).toBe('这里的草稿')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label=发送]')!.click() })
    act(() => receive('另一窗口的新进展'))
    await act(async () => reply({text:'本次回复',coverage:{complete:{},excerpts:[],skipped:[]}}))
    expect(localStorage.getItem(key)).toContain('另一窗口的新进展')
    expect(host.textContent).toContain('本次回复')
    expect(host.textContent).toContain('暂未保存')
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
