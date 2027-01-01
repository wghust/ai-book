// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { PaneDivider, usePaneWidths } from '../src/PaneDivider'

test('clamps the docked panels, uses an overlay on small windows and restores the preferred proportions', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  function Layout({ chat }: { chat: boolean }) {
    const panes = usePaneWidths(true, chat)
    return <div style={panes.style}>
      <PaneDivider side="left" {...panes.left} resize={panes.resize} />
      {chat && <PaneDivider side="right" {...panes.right} resize={panes.resize} />}
    </div>
  }
  const render = (chat: boolean) => act(() => root.render(<Layout chat={chat} />))
  const divider = (side: string) => document.querySelector<HTMLElement>('.divider-' + side)!
  const size = (side: string) => Number(divider(side).getAttribute('aria-valuenow'))
  const key = (side: string, key: string) => act(() => {
    divider(side).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
  const windowWidth = (width: number) => act(() => {
    window.innerWidth = width
    window.dispatchEvent(new Event('resize'))
  })

  render(true)
  const before = size('left')
  key('left', 'ArrowRight')
  expect(size('left')).toBe(before + 16)
  for (let i = 0; i < 40; i++) key('right', 'ArrowLeft')
  expect(1200 - size('left') - size('right')).toBe(400)
  const preferredRight = size('right')
  render(false)
  expect(divider('right')).toBeNull()
  render(true)
  expect(size('right')).toBe(preferredRight)
  windowWidth(700)
  expect(size('right')).toBe(Math.round(preferredRight * 700 / 1200))
  windowWidth(1200)
  expect(size('right')).toBe(preferredRight)
  act(() => root.unmount())
})
