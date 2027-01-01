import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'
import { basename } from './useDocuments'

export function BookPicker({ root, history, busy, choose, open }: {
  root: string; history: string[]; busy: boolean; choose: (path: string) => void; open: () => void
}) {
  const books = useMemo(() => {
    const paths = [...new Set([root, ...history].filter(Boolean))]
    const counts = new Map<string, number>()
    for (const path of paths) {
      const name = basename(path)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return paths.map(path => {
      const name = basename(path)
      return <option key={path} value={path} title={path}>{counts.get(name) === 1 ? name : path}</option>
    })
  }, [root, history])
  return <label className="book-picker" title={root || '最近打开的书籍'}>
    <select aria-label="切换书籍" value={root} disabled={busy}
      onChange={e => e.target.value === ':open' ? open() : choose(e.target.value)}>
      {!root && <option value="">最近打开的书籍</option>}
      {books}
      <option value=":open">打开其他书籍…</option>
    </select><Icon name="switcher" />
  </label>
}
export type TreeTarget = { path: string; directory: boolean }
export type MenuTarget = TreeTarget & { x: number; y: number; origin: HTMLElement }
export function FileMenu({ target, close, action }: { target: MenuTarget; close: () => void
  action: (kind: 'reveal' | 'rename' | 'copy' | 'duplicate' | 'trash') => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = ref.current!
    const box = menu.getBoundingClientRect()
    menu.style.left = Math.max(4, Math.min(innerWidth - box.width - 4, target.x)) + 'px'
    menu.style.top = Math.max(4, Math.min(innerHeight - box.height - 4, target.y)) + 'px'
    menu.querySelector('button')?.focus()
  }, [target])
  useEffect(() => {
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close() }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('blur', close); window.removeEventListener('resize', close) }
  }, [close])
  return createPortal(<div className="file-menu" role="menu" aria-label={basename(target.path)} ref={ref}
    onKeyDown={e => {
      const buttons = Array.from(ref.current!.querySelectorAll('button'))
      const idx = buttons.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(); target.origin.focus() }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); buttons[(idx + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus()
      }
    }}>
    {([['reveal','open','打开所在文件夹'],['copy','copy','拷贝'],['duplicate','newPage','制作副本'],['rename','pen','重命名…'],['trash','trash','移到废纸篓…']] as const).map(([id,icon,label]) =>
      <button key={id} role="menuitem" className={id} onClick={() => { close(); target.origin.focus(); action(id) }}><Icon name={icon}/>{label}</button>)}
  </div>, document.body)
}

export function RenameDialog({ target, cancel, submit }: {target: TreeTarget; cancel: () => void; submit: (name: string) => void}) {
  const ref = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(basename(target.path))
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    const field = input.current!
    field.focus()
    const dot = field.value.lastIndexOf('.')
    field.setSelectionRange(0, target.directory || dot < 1 ? field.value.length : dot)
    return () => el.close()
  }, [target])
  return <dialog ref={ref} className="rename-dialog" aria-labelledby="rename-title" onCancel={e => {e.preventDefault(); cancel()}}>
    <form onSubmit={e => {e.preventDefault(); if (name.trim()) submit(name.trim())}}>
      <h2 id="rename-title">重命名{target.directory ? '文件夹' : '文件'}</h2>
      <input aria-label="新名称" ref={input} value={name} required onChange={e => setName(e.target.value)} />
      <div className="choices"><button type="button" onClick={cancel}>取消</button>
      <button className="primary" disabled={!name.trim()}>重命名</button></div>
    </form></dialog>
}
