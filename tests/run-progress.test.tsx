// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { RunProgress, type RunTrace } from '../src/RunProgress'

test('live progress counts total wall time, follows stage changes and stops on completion', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  const host = document.createElement('div')
  const ui = createRoot(host)
  const trace: RunTrace = {
    started: Date.now() - 3200,
    stage: '正在读取文稿',
    model: '测试模型',
    context: '全文 4 篇',
  }
  const render = (active: boolean) => act(() => ui.render(<RunProgress active={active} trace={trace} />))
  const toggle = () => host.querySelector('button')!
  try {
    render(true)
    expect(host.querySelector('[role=timer]')?.textContent).toBe('总用时 3 秒')
    expect(host.textContent).toContain('全文 4 篇')
    expect(host.textContent).toContain('测试模型')
    expect(host.textContent).not.toContain('思考摘要')
    trace.stage = '等待模型响应'
    render(true)
    act(() => {
      vi.advanceTimersByTime(43000)
    })
    expect(host.querySelector('[role=status]')?.textContent).toBe('等待模型响应')
    expect(host.textContent).toContain('总用时 46 秒')
    expect(host.textContent).toContain('停止')
    act(() => toggle().click())
    trace.retry = '正在重连'
    render(true)
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(host.textContent).toContain('正在重连')
    expect(host.textContent).not.toContain('全文 4 篇')
    trace.elapsed = 49
    render(false)
    expect(toggle().textContent).toBe('处理详情 · 49 秒')
    expect(vi.getTimerCount()).toBe(0)
    act(() => toggle().click())
    expect(host.textContent).toContain('正在重连')
  } finally {
    act(() => ui.unmount())
    vi.useRealTimers()
  }
})

test('the public summary, update and focus remain distinct and long live previews expand in place', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const trace: RunTrace = {
    started: Date.now(),
    stage: '正在回复',
    focus: '场次衔接',
    summary: '开场。' + '镜头'.repeat(75) + '收尾。',
    note: '完成第三场',
  }
  const host = document.createElement('div')
  const ui = createRoot(host)
  try {
    act(() => ui.render(<RunProgress active trace={trace} />))
    expect(host.textContent).toContain('审阅重点场次衔接')
    expect(host.textContent).toContain('工作进展完成第三场')
    expect(host.textContent).toContain('收尾。')
    expect(host.textContent).not.toContain('开场。')
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="展开思考摘要"]')!.click())
    expect(host.textContent).toContain('开场。')
    act(() => ui.render(<RunProgress active={false} trace={{ ...trace, elapsed: 12 }} />))
    expect(host.textContent).toBe('思考摘要 · 12 秒')
    act(() => host.querySelector('button')!.click())
    expect(host.textContent).toContain('收尾。')
    expect(host.querySelector('[role=timer]')).toBeNull()
    expect(host.textContent).not.toContain('思考了')
  } finally {
    act(() => ui.unmount())
  }
})
