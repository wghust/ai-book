// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { webcrypto, createHash } from 'node:crypto'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { invoke } from '@tauri-apps/api/core'
import { ChatPanel } from '../src/ChatPanel'
import { references } from '../src/FileMentions'
import type { Runtime } from '../src/Runtimes'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
test('quoted references preserve spaces, escaped delimiters and nested paths', () => {
  expect(references('检查 @「场次/第 1 场.md」 和 @「台」」词.txt」 @「场次/第 1 场.md」')).toEqual([
    '场次/第 1 场.md',
    '台」词.txt',
  ])
})
test('book conversation, role, model, file picker and guarded multi-document edits work together', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => {
    fn()
    return 1
  })
  const host = document.createElement('div')
  document.body.append(host)
  const ui = createRoot(host)
  let state = EditorState.create({ doc: '当前未保存' })
  const view = {
    get state() {
      return state
    },
    dispatch(change: TransactionSpec) {
      state = state.update(change).state
    },
  } as EditorView
  const runtimes: Runtime[] = ['codex', 'claude'].map((id) => ({
    id,
    kind: id as Runtime['kind'],
    name: id,
    override_path: null,
    enabled: true,
    executable: '/bin/' + id,
  }))
  const applyEdit = vi.fn(async (_: string, _path: string | null, _before: string, replace: () => void) =>
    replace(),
  )
  const target = '剧本/场次 2.md'
  const render = (root: string, file: string) =>
    act(async () =>
      ui.render(
        <ChatPanel
          key={root}
          root={root}
          path={root + '/' + file}
          documentId={file}
          view={view}
          disabled={false}
          hidden={false}
          applyEdit={applyEdit}
          openFile={vi.fn()}
          refreshFiles={vi.fn()}
          runtimes={{ busy: false, error: '', rows: runtimes, command: vi.fn() }}
        />,
      ),
    )
  const ctx: Record<string, unknown>[] = []
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === 'manuscript_files') return ['一.md', target]
    if (cmd === 'runtime_models') return { items: [{ id: 'my-model', name: '测试模型' }] }
    if (cmd === 'run_agent') {
      ctx.push((args as { context: Record<string, unknown> }).context)
      return {
        text: '改好了。\n:::book-edit ' + target + '\n新对白\n:::book-end',
        coverage: {
          complete: { [target]: createHash('sha256').update('旧对白').digest('hex') },
          excerpts: [],
          skipped: [],
        },
      }
    }
  })
  const byLabel = (s: string) => host.querySelector<HTMLElement>('[aria-label="' + s + '"]')!
  const byText = (s: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(s))!
  const click = (el: HTMLElement) => act(async () => el.click())
  async function fill(el: HTMLElement, text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text)
      el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    })
  }
  try {
    await render('/剧本', '一.md')
    await click(byLabel('邀请与管理成员'))
    await click(byLabel('移出 对白教练'))
    await click(byText('新建 Bot'))
    await fill(host.querySelector('.bot-form input')!, '推理教练')
    await fill(host.querySelector('.bot-form textarea')!, '研究作案时间线')
    await click(byText('保存 Bot'))
    await click(byText('完成'))
    expect(byLabel('群成员').textContent).not.toContain('对白教练')
    await click(byLabel('私聊 推理教练'))
    await click(byLabel('选择模型'))
    await click(byText('测试模型'))
    const field = byLabel('给 AI 的写作要求')
    await fill(field, '检查 @场次')
    expect(host.querySelectorAll('[role=option]')).toHaveLength(1)
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    })
    expect(host.querySelector('[role=option]')).toBeTruthy()
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await click(byLabel('发送'))
    expect(ctx[0]).toMatchObject({
      model: 'my-model',
      bot: '推理教练：研究作案时间线',
      file: '一.md',
      document: '当前未保存',
      whole: true,
      mentions: [target],
    })
    expect(applyEdit).not.toHaveBeenCalled()
    expect(host.textContent).toContain('待确认修改')
    state = EditorState.create({ doc: '已被修改' })
    await render('/剧本', target)
    await click(byText('采用并保存修改'))
    await vi.waitFor(() => expect(host.textContent).toContain('原文已变化'))
    expect(applyEdit).not.toHaveBeenCalled()
    state = EditorState.create({ doc: '旧对白' })
    await click(byText('采用并保存修改'))
    await vi.waitFor(() => expect(state.doc.toString()).toBe('新对白'))
    expect(applyEdit).toHaveBeenCalledOnce()
    await fill(byLabel('阅读范围'), 'file')
    await fill(field, '继续')
    await click(byLabel('发送'))
    expect(ctx[1]).toMatchObject({ whole: false, history: [], mentions: [] })
    await fill(byLabel('对话运行器'), 'claude')
    expect(byLabel('选择模型').textContent).toContain('默认模型')
    await render('/新项目', '一.md')
    expect(byLabel('群成员').textContent).toContain('对白教练')
    expect(byLabel('群成员').textContent).not.toContain('推理教练')
    expect(host.querySelectorAll('article.message')).toHaveLength(0)
    await render('/剧本', '一.md')
    expect(byLabel('群聊与私聊').textContent).toContain('推理教练')
    await fill(byLabel('对话运行器'), 'codex')
    expect(byLabel('选择模型').textContent).toContain('my-model')
  } finally {
    act(() => ui.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
