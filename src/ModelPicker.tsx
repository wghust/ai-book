import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import { ChatDialog } from './ChatDialog'
import { Icon } from './Icon'
import type { Runtime } from './Runtimes'

type Catalog = { items: { id: string; name: string }[]; notice?: string }
type PickerProps = { runtime: Runtime; model: string; onSelect: (model: string) => void; busy: boolean }
export function ModelPicker(props: PickerProps) {
  const [open, setOpen] = useState(false)
  if (props.runtime.kind === 'dsh') return null
  return (
    <>
      <button
        className="model-trigger"
        title={props.model || '跟随运行器默认模型'}
        aria-label="选择模型"
        disabled={props.busy}
        onClick={() => setOpen(true)}
      >
        <span>{props.model || '默认模型'}</span>
        <Icon name="down" />
      </button>
      {open && <ModelDialog {...props} close={() => setOpen(false)} />}
    </>
  )
}
function ModelDialog({ runtime, model, onSelect, close }: PickerProps & { close: () => void }) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [manual, setManual] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let current = true
    setCatalog(undefined)
    invoke<Catalog>('runtime_models', { id: runtime.id })
      .then((c) => {
        if (current) setCatalog(c)
      })
      .catch((e) => {
        if (current) setCatalog({ items: [], notice: String(e) })
      })
    return () => {
      current = false
    }
  }, [runtime.id, refresh])
  function pick(id: string) {
    onSelect(id)
    close()
  }
  return (
    <ChatDialog title={runtime.name + ' · 选择模型'} close={close}>
      <div className="model-list">
        <button aria-pressed={!model} onClick={() => pick('')}>
          运行器默认{!model && <Icon name="check" />}
        </button>
        {catalog?.items.map((m) => (
          <button key={m.id} aria-pressed={model === m.id} onClick={() => pick(m.id)}>
            <span>
              {m.name}
              {m.name !== m.id && <small>{m.id}</small>}
            </span>
            {model === m.id && <Icon name="check" />}
          </button>
        ))}
        {model && !catalog?.items.some((m) => m.id === model) && (
          <button aria-pressed onClick={() => pick(model)}>
            {model}
            <Icon name="check" />
          </button>
        )}
      </div>
      <div className="model-info">
        <small role="status">
          {!catalog ? '正在读取本机模型…' : catalog.notice || '选择模型或使用运行器默认值'}
        </small>
        <button disabled={!catalog} onClick={() => setRefresh(refresh + 1)}>
          刷新
        </button>
      </div>
      <form
        className="manual-model"
        onSubmit={(e) => {
          e.preventDefault()
          if (manual.trim()) pick(manual.trim())
        }}
      >
        <input
          aria-label="自定义模型 ID"
          placeholder="输入其他模型 ID"
          maxLength={240}
          value={manual}
          onChange={(e) => setManual(e.target.value)}
        />
        <button className="primary" disabled={!manual.trim() || /\s|^-/.test(manual.trim())}>
          使用
        </button>
      </form>
    </ChatDialog>
  )
}
