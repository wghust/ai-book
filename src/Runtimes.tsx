import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Icon } from './Icon'
import './runtime-settings.css'

export const providers = { claude: 'Claude Code', codex: 'Codex', dsh: 'DeepSeek Harness' }
export type Agent = keyof typeof providers
export type Runtime = {
  id: string
  kind: Agent
  name: string
  enabled: boolean
  executable: string | null
  override_path: string | null
  auto_path?: string | null
  source?: string | null
}

const installation: Record<Agent, string> = {
  codex: '安装 Codex 桌面版或 Codex CLI 后，点「重新检索」。',
  claude: '安装 Claude Code 命令行工具后，点「重新检索」。',
  dsh: '安装 DeepSeek Harness 桌面版或命令行工具（dsh）后，点「重新检索」。',
}
function legacyProfile() {
  try {
    return localStorage.getItem('book.runtime')
  } catch {
    return null
  }
}

export function useRuntimes() {
  const [rows, setRows] = useState<Runtime[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const tail = useRef<{ name: string; result: Promise<boolean> }>()
  const command = useCallback((name: string, args: Record<string, unknown> = {}) => {
    // Coalesce overlapping scans. Serialize writes with scans, including a scan on dialog reopen.
    const previous = tail.current
    if (name === 'runtime_list' && previous?.name === name) return previous.result
    setBusy(true)
    async function execute() {
      try {
        setRows(await invoke<Runtime[]>(name, args))
        setError('')
        return true
      } catch (e) {
        setError(String(e))
        return false
      }
    }
    const result = (previous ? previous.result.then(execute) : execute()).finally(() => {
      if (tail.current?.result === result) {
        tail.current = undefined
        setBusy(false)
      }
    })
    tail.current = { name, result }
    return result
  }, [])
  useEffect(() => {
    void command('runtime_list', { legacy: legacyProfile() })
  }, [command])
  return useMemo(() => ({ rows, busy, error, command }), [rows, busy, error, command])
}

export type RuntimeStore = ReturnType<typeof useRuntimes>

function RuntimeRow({ row, store }: { row: Runtime; store: RuntimeStore }) {
  const manual = !!row.override_path
  const broken = manual && !row.executable
  const status = broken ? '手动路径失效' : row.executable ? '已发现' : '未找到'
  const origin = row.source || '本机'
  const mode = manual ? '手动选择' : '自动检索'
  return (
    <section className="runtime-row" aria-label={row.name}>
      <div className="runtime-main">
        <div className="runtime-title">
          <strong>{row.name}</strong>
          {row.name !== providers[row.kind] && <small>{providers[row.kind]}</small>}
        </div>
        <button
          className="runtime-toggle"
          type="button"
          role="switch"
          aria-label={'启用 ' + row.name}
          aria-checked={row.enabled}
          disabled={store.busy || (!row.executable && !row.enabled)}
          onClick={() => void store.command('runtime_enable', { id: row.id, enabled: !row.enabled })}
        />
      </div>
      <details>
        <summary
          aria-label={[row.name, status, mode, !manual && row.executable && origin, '路径设置']
            .filter(Boolean)
            .join('，')}
        >
          <span className={'runtime-state ' + (broken ? 'invalid' : row.executable ? 'found' : '')}>
            {status}
          </span>
          {!broken && <span> · {mode}</span>}
          {!manual && row.executable && <span> · {origin}</span>}
          <Icon name="down" />
        </summary>
        <div className="runtime-location">
          {manual && (
            <div>
              手动路径<code>{row.override_path}</code>
            </div>
          )}
          <div>
            自动检索{row.auto_path && row.source ? ' · ' + origin : ''}
            <code>{row.auto_path || (!manual && row.executable) || '未找到可用程序'}</code>
          </div>
          <button
            type="button"
            disabled={store.busy}
            aria-label={'手动选择 ' + row.name}
            onClick={() => void store.command('runtime_pick', { id: row.id })}
          >
            手动选择程序…
          </button>
        </div>
      </details>
      {manual && (
        <div className="runtime-recover">
          <small>
            {row.auto_path
              ? '已自动找到 · ' + origin
              : broken
                ? '恢复自动后，可重新检索已安装的程序。'
                : '暂未自动找到程序，恢复后此配置可能无法使用。'}
          </small>
          <button
            type="button"
            aria-label={'恢复自动 ' + row.name}
            disabled={store.busy}
            onClick={() => void store.command('runtime_auto', { id: row.id })}
          >
            恢复自动
          </button>
        </div>
      )}
      {!row.executable && !row.auto_path && <p className="runtime-help">{installation[row.kind]}</p>}
    </section>
  )
}

export function RuntimeManager({ store }: { store: RuntimeStore }) {
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Agent>('codex')
  const [scanning, setScanning] = useState(true)
  const refresh = useCallback(async () => {
    setScanning(true)
    try {
      await store.command('runtime_list', { legacy: legacyProfile() })
    } finally {
      setScanning(false)
    }
  }, [store.command])
  useEffect(() => {
    void refresh()
  }, [refresh])
  const found = store.rows.filter((row) => row.executable)
  return (
    <div className="runtime-manager">
      <div className="runtime-overview">
        <strong role="status">
          {scanning
            ? '正在检索本机…'
            : store.error && !store.rows.length
              ? '检索未完成'
              : '已发现 ' +
                found.length +
                ' 个 · 已启用 ' +
                found.filter((row) => row.enabled).length +
                ' 个'}
        </strong>
        <button type="button" className="runtime-refresh" disabled={store.busy || scanning} onClick={refresh}>
          <Icon name="find" />
          重新检索
        </button>
      </div>
      {!!store.rows.length && (
        <div className="runtime-list">
          {store.rows.map((row) => (
            <RuntimeRow key={row.id} row={row} store={store} />
          ))}
        </div>
      )}
      <p className="runtime-help">开启后，所有书籍都可以使用。首次使用前请先在相应工具中登录。</p>
      {adding ? (
        <form
          className="runtime-form"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!name.trim() || store.busy) return
            if (await store.command('runtime_add', { kind, name: name.trim() })) {
              setAdding(false)
              setName('')
            }
          }}
        >
          <label>
            运行器类型
            <select value={kind} disabled={store.busy} onChange={(e) => setKind(e.target.value as Agent)}>
              {Object.entries(providers).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            配置名称
            <input
              autoFocus
              disabled={store.busy}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如 Codex 工作账号"
            />
          </label>
          <div>
            <button type="button" disabled={store.busy} onClick={() => setAdding(false)}>
              取消
            </button>
            <button className="primary" disabled={store.busy || !name.trim()}>
              添加
            </button>
          </div>
        </form>
      ) : (
        <button className="runtime-add" disabled={store.busy} onClick={() => setAdding(true)}>
          ＋ 添加运行器配置
        </button>
      )}
      {store.error && <p role="alert">{store.error}</p>}
    </div>
  )
}
