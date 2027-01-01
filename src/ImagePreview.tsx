import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icon'

type Size = { width: number; height: number }
type ImageProps = { src: string; name: string; onError: () => void }

function useArea() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = ref.current!
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { ref, ...size }
}

function ImageTool({ icon, label, onClick, disabled }: {
  icon: IconName; label: string; onClick: () => void; disabled?: boolean
}) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <Icon name={icon} />
  </button>
}

function ImageLightbox({ src, name, size, onClose, onError }: ImageProps & { size: Size; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const area = useArea()
  const [angle, setAngle] = useState(0)
  const [zoom, setZoom] = useState<number | null>(null)
  const sideways = angle % 180 !== 0
  const width = sideways ? size.height : size.width
  const height = sideways ? size.width : size.height
  const fit = width && height ? Math.min(8, area.width / width, area.height / height) : 1
  const scale = zoom ?? fit
  const minScale = Math.min(0.1, fit)
  const changeScale = (factor: number) => setZoom(Math.max(minScale, Math.min(8, scale * factor)))

  return createPortal(<dialog ref={dialog} className="image-lightbox" aria-label={name + ' 全屏预览'}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="image-viewport" ref={area.ref} tabIndex={0} aria-label="图片浏览区域"
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <button type="button" className="image-frame" aria-label="收起图片" onClick={onClose}
        style={{ width: width * scale, height: height * scale }}>
        <img src={src} alt={name} decoding="async" draggable={false} onError={onError}
          style={{ width: size.width * scale, height: size.height * scale,
            transform: 'translate(-50%, -50%) rotate(' + angle + 'deg)' }} />
      </button>
    </div>
    <div className="image-tools" role="group" aria-label="图片预览工具">
      <ImageTool icon="zoomOut" label="缩小" disabled={scale <= minScale} onClick={() => changeScale(1 / 1.5)} />
      <button title="以原始大小显示" aria-label="原始大小" onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
      <ImageTool icon="zoomIn" label="放大" disabled={scale >= 8} onClick={() => changeScale(1.5)} />
      <ImageTool icon="fit" label="适应窗口" onClick={() => setZoom(null)} />
      <ImageTool icon="rotate" label="顺时针旋转 90°" onClick={() => setAngle(a => (a + 90) % 360)} />
    </div>
    <button type="button" className="lightbox-close" autoFocus aria-label="收起放大预览" title="关闭预览（Esc）"
      onClick={onClose}><Icon name="x" /></button>
  </dialog>, document.body)
}

export function ImagePreview({ src, name, onError }: ImageProps) {
  const area = useArea()
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [expanded, setExpanded] = useState(false)
  const fit = size.width && size.height ? Math.min(1, area.width / size.width, area.height / size.height) : 0
  return <div className="image-viewer" ref={area.ref}>
    <button type="button" className="image-thumbnail" hidden={!fit} aria-haspopup="dialog"
      aria-expanded={expanded} aria-label="点击放大图片" title="点击放大图片"
      onClick={event => { event.currentTarget.focus({ preventScroll: true }); setExpanded(true) }}
      style={{ width: size.width * fit, height: size.height * fit }}>
      <img src={src} alt={name} decoding="async" draggable={false} onError={onError}
        onLoad={event => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
    </button>
    {expanded && <ImageLightbox src={src} name={name} size={size} onError={onError} onClose={() => setExpanded(false)} />}
  </div>
}
