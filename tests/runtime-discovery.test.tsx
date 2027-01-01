// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { RuntimeManager, useRuntimes, type Runtime, type RuntimeStore } from '../src/Runtimes'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const ipc = vi.mocked(invoke)
const codex: Runtime = {
  id: 'codex',
  kind: 'codex',
  name: 'Codex',
  enabled: false,
  executable: '/opt/homebrew/bin/codex',
  auto_path: '/opt/homebrew/bin/codex',
  source: 'Homebrew',
  override_path: null,
}
const claude: Runtime = {
  id: 'claude',
  kind: 'claude',
  name: 'Claude Code',
  enabled: false,
  executable: null,
  auto_path: null,
  source: null,
  override_path: null,
}

let host: HTMLDivElement
let ui: Root
let store: RuntimeStore

function App({ open }: { open: boolean }) {
  store = useRuntimes()
  return open ? <RuntimeManager store={store} /> : null
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  ipc.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  ui = createRoot(host)
})

afterEach(() => {
  act(() => ui.unmount())
  host.remove()
  localStorage.removeItem('book.runtime')
})

const render = (open: boolean) => act(async () => ui.render(<App open={open} />))
const row = (name: string) => host.querySelector<HTMLElement>('.runtime-row[aria-label="' + name + '"]')!
const button = (name: string) => host.querySelector<HTMLButtonElement>('button[aria-label="' + name + '"]')!
const refresh = () => host.querySelector<HTMLButtonElement>('.runtime-refresh')!
const click = (el: HTMLElement) => act(async () => el.click())

test('startup, settings open and manual refresh use the current legacy profile and update discovery results', async () => {
  localStorage.setItem('book.runtime', 'claude')
  ipc.mockResolvedValueOnce([claude]).mockResolvedValueOnce([claude, codex])
  await render(false)
  expect(ipc.mock.calls).toEqual([['runtime_list', { legacy: 'claude' }]])
  expect(store.rows).toEqual([claude])
  await render(true)
  expect(ipc).toHaveBeenCalledTimes(2)
  expect(ipc).toHaveBeenLastCalledWith('runtime_list', { legacy: 'claude' })
  expect(host.querySelector('[role=status]')?.textContent).toContain('已发现 1 个')
  expect(row('Codex').querySelector('summary')?.textContent).toContain('已发现 · 自动检索 · Homebrew')
  expect(row('Codex').querySelector('details')!.open).toBe(false)
  expect(row('Codex').querySelector('code')?.textContent).toBe(codex.executable)
  expect(button('启用 Codex').disabled).toBe(false)
  expect(row('Claude Code').querySelector('summary')?.textContent).toContain('未找到')
  expect(button('启用 Claude Code').disabled).toBe(true)
  expect(refresh().textContent).toContain('重新检索')
  const found = {
    ...claude,
    executable: '/usr/local/bin/claude',
    auto_path: '/usr/local/bin/claude',
    source: 'PATH',
  }
  localStorage.removeItem('book.runtime')
  ipc.mockResolvedValueOnce([found, codex])
  await click(refresh())
  expect(ipc).toHaveBeenLastCalledWith('runtime_list', { legacy: null })
  expect(button('启用 Claude Code').disabled).toBe(false)
  expect(row('Claude Code').querySelector('summary')?.textContent).toContain('PATH')
  await render(false)
  ipc.mockResolvedValueOnce([codex])
  await render(true)
  expect(ipc).toHaveBeenCalledTimes(4)
  expect(host.querySelectorAll('.runtime-row')).toHaveLength(1)
})

test('an invalid manual path can return to automatic discovery without opening the path picker', async () => {
  const broken = { ...codex, enabled: true, override_path: '/old/codex', executable: null }
  ipc.mockResolvedValueOnce([broken]).mockResolvedValueOnce([{ ...codex, enabled: true }])
  await render(true)
  expect(row('Codex').querySelector('summary')?.textContent).toContain('手动路径失效')
  expect(button('启用 Codex').disabled).toBe(false)
  expect(button('恢复自动 Codex').closest('details')).toBeNull()
  expect(host.querySelector('[role=status]')?.textContent).toContain('已发现 0 个')
  await click(button('恢复自动 Codex'))
  expect(ipc.mock.calls).toEqual([
    ['runtime_list', { legacy: null }],
    ['runtime_auto', { id: 'codex' }],
  ])
  expect(row('Codex').querySelector('summary')?.textContent).toContain('自动检索')
  expect(row('Codex').textContent).not.toContain('/old/codex')
  expect(button('启用 Codex').getAttribute('aria-checked')).toBe('true')
  expect(button('恢复自动 Codex')).toBeNull()
})

test('manual fallback, enabling an executable, and named profiles still work', async () => {
  const manual = { ...claude, executable: '/tools/claude', override_path: '/tools/claude' }
  const enabled = { ...manual, enabled: true }
  const added = { ...claude, id: 'extra', name: '剧本项目' }
  ipc
    .mockResolvedValueOnce([claude])
    .mockResolvedValueOnce([manual])
    .mockResolvedValueOnce([enabled])
    .mockResolvedValueOnce([enabled, added])
  await render(true)
  await click(row('Claude Code').querySelector('summary')!)
  await click(button('手动选择 Claude Code'))
  expect(ipc).toHaveBeenLastCalledWith('runtime_pick', { id: 'claude' })
  expect(row('Claude Code').querySelector('summary')?.textContent).toContain('手动选择')
  expect(button('启用 Claude Code').getAttribute('role')).toBe('switch')
  await click(button('启用 Claude Code'))
  expect(ipc).toHaveBeenLastCalledWith('runtime_enable', { id: 'claude', enabled: true })
  expect(button('启用 Claude Code').getAttribute('aria-checked')).toBe('true')
  await click(host.querySelector('.runtime-add')!)
  const add = host.querySelector<HTMLButtonElement>('.runtime-form .primary')!
  expect(add.disabled).toBe(true)
  await act(async () => {
    const select = host.querySelector('select')!
    select.value = 'claude'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    const input = host.querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  剧本项目  ')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click(add)
  expect(ipc).toHaveBeenLastCalledWith('runtime_add', { kind: 'claude', name: '剧本项目' })
  expect(row('剧本项目').textContent).toContain('Claude Code')
  expect(host.querySelector('.runtime-form')).toBeNull()
})

test('a failed scan can be retried without clearing the last successful result', async () => {
  ipc.mockResolvedValueOnce([codex]).mockRejectedValueOnce('无法访问目录').mockResolvedValueOnce([claude])
  await render(true)
  await click(refresh())
  expect(host.querySelector('[role=alert]')?.textContent).toContain('无法访问目录')
  expect(row('Codex')).toBeTruthy()
  expect(refresh().disabled).toBe(false)
  await click(refresh())
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(row('Claude Code')).toBeTruthy()
  expect(store.busy).toBe(false)
})

function pending() {
  let resolve!: (rows: Runtime[]) => void
  const result = new Promise<Runtime[]>((done) => {
    resolve = done
  })
  return { result, resolve }
}
test('overlapping scans coalesce and a settings reopen cannot race an in-flight profile change', async () => {
  const first = pending(),
    write = pending(),
    next = pending()
  ipc.mockReturnValueOnce(first.result).mockReturnValueOnce(write.result).mockReturnValueOnce(next.result)
  await render(false)
  await render(true)
  expect(ipc).toHaveBeenCalledTimes(1)
  expect(refresh().disabled).toBe(true)
  await act(async () => first.resolve([codex]))
  await click(button('启用 Codex'))
  expect(button('启用 Codex').disabled).toBe(true)
  await render(false)
  await render(true)
  await render(false)
  await render(true)
  expect(ipc.mock.calls.map(([cmd]) => cmd)).toEqual(['runtime_list', 'runtime_enable'])
  await act(async () => write.resolve([{ ...codex, enabled: true }]))
  expect(ipc.mock.calls.map(([cmd]) => cmd)).toEqual(['runtime_list', 'runtime_enable', 'runtime_list'])
  expect(store.busy).toBe(true)
  expect(button('启用 Codex').disabled).toBe(true)
  await act(async () => next.resolve([{ ...codex, enabled: true }, claude]))
  expect(store.busy).toBe(false)
  expect(refresh().disabled).toBe(false)
  expect(button('启用 Codex').getAttribute('aria-checked')).toBe('true')
  expect(host.querySelectorAll('.runtime-row')).toHaveLength(2)
})
