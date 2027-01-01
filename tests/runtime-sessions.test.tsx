// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { ChatPanel } from '../src/ChatPanel'
import { type Runtime } from '../src/Runtimes'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
test('automatic dispatch resumes the current session, isolates new sessions and respects disabled profiles', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const profiles: Runtime[] = ['codex', 'claude', 'second-codex'].map((id) => ({
    id,
    kind: id === 'claude' ? 'claude' : 'codex',
    name: id,
    enabled: true,
    executable: '/bin/' + id,
    override_path: null,
  }))
  const contexts: [string, number][] = []
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === 'run_agent') {
      const { agent, context } = args as { agent: string; context: { history: unknown[] } }
      contexts.push([agent, context.history.length])
      return { text: '第一轮回复', coverage: { complete: {}, excerpts: [], skipped: [] } }
    }
  })
  const host = document.createElement('div')
  document.body.append(host)
  const r = createRoot(host)
  try {
    const render = (path = '/Book/test.md') =>
      act(async () =>
        r.render(
          <ChatPanel
            root="/Book"
            key={path}
            path={path}
            documentId="doc"
            disabled={false}
            hidden={false}
            view={null}
            applyEdit={vi.fn()}
            openFile={vi.fn()}
            refreshFiles={vi.fn()}
            runtimes={{ rows: profiles, busy: false, error: '', command: vi.fn() }}
          />,
        ),
      )
    const click = async (b: HTMLElement) => act(async () => b.click())
    await render()
    await click(host.querySelector('[aria-label="群聊与私聊"]')!)
    await click(host.querySelector('[aria-label="打开私聊 通用助手"]')!)
    const picker = () => host.querySelector<HTMLSelectElement>('select[aria-label="对话运行器"]')!
    const choose = (id: string) =>
      act(async () => {
        picker().value = id
        picker().dispatchEvent(new Event('change', { bubbles: true }))
      })
    expect(picker().value).toBe('codex')
    expect(host.querySelector('.runtime-manager')).toBeNull()
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === '构思提纲')!)
    expect(host.querySelector('textarea')!.value).toContain('提纲')
    expect(contexts).toHaveLength(0)
    async function send() {
      await act(async () => {
        const el = host.querySelector('textarea')!
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '你好')
        el.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click(host.querySelector('[aria-label="发送"]')!)
    }
    await send()
    await send()
    await click(host.querySelector('[aria-label="新建对话"]')!)
    expect(host.querySelectorAll('article.message')).toHaveLength(0)
    await send()
    await act(async () => {
      const el = host.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '尚未发送的想法')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === '仅对话')!)
    await choose('second-codex')
    expect(host.querySelectorAll('article.message')).toHaveLength(0)
    expect(host.querySelector('textarea')!.value).toBe('尚未发送的想法')
    expect(
      [...host.querySelectorAll('button')]
        .find((b) => b.textContent === '仅对话')
        ?.getAttribute('aria-pressed'),
    ).toBe('true')
    await send()
    await render('/Book/another.md')
    expect(picker().value).toBe('second-codex')
    expect(host.querySelectorAll('article.message')).toHaveLength(2)
    await render()
    expect(picker().value).toBe('second-codex')
    expect(host.querySelectorAll('article.message')).toHaveLength(2)
    await choose('codex')
    await send()
    profiles[0] = { ...profiles[0], enabled: false }
    await render()
    await send()
    expect([...picker().options].map((o) => o.value)).toEqual(['claude', 'second-codex'])
    expect(contexts).toEqual([
      ['codex', 0],
      ['codex', 2],
      ['codex', 0],
      ['second-codex', 0],
      ['codex', 0],
      ['claude', 0],
    ])
    await click(host.querySelector('[aria-label="历史会话"]')!)
    expect(host.querySelectorAll('.session-history > details')).toHaveLength(4)
    await click(host.querySelector('[aria-label="关闭"]')!)
    await click(host.querySelector('[aria-label="全局运行器设置"]')!)
    expect(host.querySelector('dialog .runtime-manager')).not.toBeNull()
  } finally {
    act(() => r.unmount())
    host.remove()
  }
})
