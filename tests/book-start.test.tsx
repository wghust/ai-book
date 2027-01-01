// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { BookStart } from '../src/BookStart'

test('library supports path search, IME-safe Return, icon view and switching back to templates', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const draft = vi.fn(), reopen = vi.fn()
  const paths = ['/Documents/计划', '/Downloads/计划']
  act(() => root.render(<BookStart runtimes={{rows:[], error:'', busy:false, command:vi.fn()}}
    history={paths} enter={vi.fn()} draft={draft} reopen={reopen} busy={false} />))
  const input = host.querySelector('input')!
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const enter = (isComposing = false) => act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key:'Enter', isComposing }))
  })
  const click = (label: string) => act(() => {
    Array.from(host.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') || b.textContent) === label)!.click()
  })
  try {
    expect(host.querySelectorAll('.templates button')).toHaveLength(4)
    click('最近打开')
    expect(host.querySelector('.templates')).toBeNull()
    click('图标视图')
    expect(host.querySelectorAll('.recents.grid button')).toHaveLength(2)
    type('计划')
    enter()
    expect(reopen).not.toHaveBeenCalled()
    type('downloads')
    enter(true)
    expect(reopen).not.toHaveBeenCalled()
    enter()
    expect(reopen).toHaveBeenCalledWith(paths[1])
    type('没有这本书')
    expect(host.querySelector('[role=status]')).toBeTruthy()
    click('开始写作')
    expect(input.value).toBe('')
    type('会议')
    enter()
    expect(draft).toHaveBeenCalledWith(expect.stringContaining('# 会议记录'))
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
