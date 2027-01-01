import { useEffect, useRef, type ReactNode } from 'react'
import { Icon } from './Icon'

export function ChatDialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    if (typeof el.showModal === 'function') el.showModal()
    else el.setAttribute('open', '')
    el.querySelector<HTMLInputElement>('.new-book input')?.focus()
    return () => {
      if (el.open) el.close?.()
    }
  }, [])
  return (
    <dialog
      className="chat-dialog"
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) {
          const box = ref.current!.getBoundingClientRect()
          if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
            close()
        }
      }}
    >
      <header>
        <h2>{title}</h2>
        <button className="chat-tool" aria-label="关闭" onClick={close}><Icon name="x"/></button>
      </header>
      {children}
    </dialog>
  )
}

