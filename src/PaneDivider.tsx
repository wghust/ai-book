import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'

type Side = 'left' | 'right'
type Sizes = Partial<Record<Side, number>>
const key = 'book.pane-ratios'
const clamp = (size: number, min: number, max: number) => Math.max(min, Math.min(size, max))

function readSizes(): Sizes {
  const sizes: Sizes = {}
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}')
    for (const side of ['left', 'right'] as const) {
      const value = stored?.[side]
      if (typeof value === 'number' && value > 0 && value < 1) sizes[side] = value
    }
  } catch { /* Use the default layout when preferences are unavailable. */ }
  return sizes
}

export function usePaneWidths(sidebar: boolean, chat: boolean) {
  const [ratios, setRatios] = useState(readSizes)
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  const overlay = width <= 850
  const editorMin = width > 1060 ? 400 : 320
  const leftMin = 144
  const rightMin = 244
  const leftDefault = overlay ? 166 : clamp(width * .19, 176, 252)
  const rightDefault = overlay ? 326 : clamp(width * .31, 314, 416)
  const left = clamp(ratios.left ? width * ratios.left : leftDefault, leftMin,
    width - editorMin - (chat && !overlay ? rightMin : 0))
  const rightMax = overlay ? width - 80 : width - editorMin - (sidebar ? left : 0)
  const right = clamp(ratios.right ? width * ratios.right : rightDefault, rightMin, rightMax)
  const leftMax = width - editorMin - (chat && !overlay ? right : 0)

  function resize(side: Side, pixels: number, save: boolean) {
    const size = side === 'left' ? clamp(pixels, leftMin, leftMax) : clamp(pixels, rightMin, rightMax)
    const next = { ...ratios, [side]: size / width }
    setRatios(next)
    if (save) {
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep the in-memory layout. */ }
    }
  }
  return {
    style: { '--left-pane-width': left + 'px', '--right-pane-width': right + 'px' } as CSSProperties,
    left: { size: left, min: leftMin, max: leftMax },
    right: { size: right, min: rightMin, max: rightMax },
    resize,
  }
}

type Props = {
  side: Side; size: number; min: number; max: number
  resize: (side: Side, size: number, save: boolean) => void
}
export function PaneDivider({ side, size, min, max, resize }: Props) {
  const drag = useRef<{ x: number; size: number; pointer: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const sign = side === 'left' ? 1 : -1
  const label = side === 'left' ? '调整文件栏宽度' : '调整写作助手宽度'
  function move(event: PointerEvent<HTMLDivElement>, save: boolean) {
    const start = drag.current
    if (start && start.pointer === event.pointerId) resize(side, start.size + (event.clientX - start.x) * sign, save)
  }
  return <div className={'pane-divider divider-' + side + (dragging ? ' dragging' : '')}
    role="separator" aria-controls={side === 'left' ? 'book-navigation' : 'writing-assistant'} aria-label={label} title={label} aria-orientation="vertical" tabIndex={0}
    aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(size)}
    aria-valuetext={Math.round(size) + ' 像素'}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { x: event.clientX, size, pointer: event.pointerId }
      setDragging(true)
    }}
    onPointerMove={event => move(event, false)}
    onPointerUp={event => move(event, true)}
    onLostPointerCapture={() => { drag.current = null; setDragging(false) }}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      resize(side, size + (event.key === 'ArrowLeft' ? -16 : 16) * sign, true)
    }}
  />
}
