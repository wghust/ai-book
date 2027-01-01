import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Icon } from './Icon'
import { fileIcon, type PreviewKind } from './FilePreview'
import { type MenuTarget } from './BookControls'
import { basename } from './useDocuments'

export type Entry = { name: string; directory: boolean; preview?: PreviewKind | null }
export type EntryDraft = { kind: 'file' | 'folder'; parent: string }
type FileProps = {
  root: string
  dir: string
  current: string | null
  refresh: number
  rootEntries?: Entry[]
  busy: boolean
  open: (path: string, preview?: PreviewKind | null) => void
  setDir: (dir: string) => void
  draft: EntryDraft | null
  begin: (kind: EntryDraft['kind']) => void
  cancel: () => void
  submit: (name: string) => Promise<void>
  menu: (target: MenuTarget) => void
  focusFolder: MutableRefObject<string | null>
}

function NameRow({
  draft,
  entries,
  busy,
  cancel,
  submit,
}: Pick<FileProps, 'busy' | 'cancel' | 'submit'> & { draft: EntryDraft; entries: Entry[] }) {
  const file = draft.kind === 'file'
  const [name, setName] = useState(() => {
    const base = file ? '未命名文稿' : '新文件夹'
    let label = base
    for (let n = 2; entries.some((e) => e.name === label + (file ? '.md' : '')); n++) label = base + ' ' + n
    return label
  })
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
    input.current?.scrollIntoView?.({ block: 'nearest' })
  }, [draft])
  const trimmed = name.trim()
  const extension = file && !/\.(md|markdown|txt)$/i.test(trimmed) ? '.md' : ''
  async function commit() {
    if (busy || submitting.current) return
    const problem = !trimmed
      ? '请输入名称'
      : trimmed.startsWith('.') || /[/:\u0000-\u001f\u007f-\u009f]/u.test(trimmed)
        ? '名称不能以点开头，也不能含有斜杠、冒号或控制字符'
        : entries.some((e) => e.name === trimmed + extension)
          ? '此位置已有同名项目，请换个名称'
          : ''
    if (problem) {
      setError(problem)
      input.current?.focus()
      return
    }
    submitting.current = true
    try {
      await submit(trimmed)
    } catch (e) {
      setError(String(e))
    } finally {
      submitting.current = false
      input.current?.focus()
    }
  }
  return (
    <li className="name-entry">
      <div className="name-field">
        <Icon name={file ? 'page' : 'folder'} />
        <input
          ref={input}
          aria-label={file ? '文稿名称' : '文件夹名称'}
          value={name}
          title="回车创建，Esc 取消"
          spellCheck={false}
          readOnly={busy}
          aria-invalid={!!error}
          aria-describedby={error ? 'entry-error' : undefined}
          onChange={(e) => {
            setName(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              void commit()
            }
            if (e.key === 'Escape' && !busy) {
              e.preventDefault()
              cancel()
            }
          }}
        />
        {extension && <span aria-hidden="true">{extension}</span>}
        <button aria-label="确认创建" title="回车创建" disabled={busy} onClick={() => void commit()}>
          <Icon name="check" />
        </button>
      </div>
      {error && (
        <div className="entry-error" role="alert" id="entry-error">
          {error}
        </div>
      )}
      <div className="name-hint">
        <span>↵ 创建</span>
        <button disabled={busy} onClick={cancel} title="Esc">
          取消
        </button>
      </div>
    </li>
  )
}

type TreeProps = FileProps & {
  parent: string
  expanded: Set<string>
  toggle: (path: string) => void
  select: (path: string) => void
  cancelNaming: () => void
}
function Tree(props: TreeProps) {
  const { root, parent, dir, current, refresh, busy, open, draft, expanded, toggle, select, focusFolder } =
    props
  const [entries, setEntries] = useState<Entry[]>([])
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let live = true
    if (!parent && props.rootEntries) {
      setEntries(props.rootEntries)
      setLoaded(true)
      setError('')
      return
    }
    void invoke<Entry[]>('book_entries', { root, relative: parent })
      .then((items) => {
        if (live) {
          setEntries(items)
          setError('')
          setLoaded(true)
        }
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
    return () => {
      live = false
    }
  }, [root, parent, refresh, props.rootEntries])
  const naming = draft?.parent === parent
  return (
    <ul className="file-tree">
      {error && <li role="alert">{error}</li>}
      {naming && (loaded || error) && (
        <NameRow
          key={draft.kind}
          draft={draft}
          entries={entries}
          busy={busy}
          cancel={props.cancelNaming}
          submit={props.submit}
        />
      )}
      {loaded && !entries.length && !error && !naming && (
        <li className="empty-dir">{parent ? '空文件夹' : '暂无文件'}</li>
      )}
      {entries.map((item) => {
        const path = parent ? parent + '/' + item.name : item.name
        const isOpen = expanded.has(path)
        return (
          <li key={path}>
            <div className={'tree-line' + (item.directory && dir === path ? ' target-folder' : '')}>
              {item.directory && (
                <button
                  className="disclosure"
                  title={isOpen ? '折叠' : '展开'}
                  aria-label={(isOpen ? '折叠 ' : '展开 ') + item.name}
                  aria-expanded={isOpen}
                  disabled={busy}
                  onClick={() => toggle(path)}
                >
                  <Icon name={isOpen ? 'down' : 'right'} />
                </button>
              )}
              <button
                className="file-row"
                aria-haspopup="menu"
                onContextMenu={e => { e.preventDefault(); if (!busy) props.menu({path, directory:item.directory, x:e.clientX, y:e.clientY, origin:e.currentTarget}) }}
                onKeyDown={e => {
                  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                    e.preventDefault(); const box = e.currentTarget.getBoundingClientRect()
                    props.menu({path, directory:item.directory, x:box.left, y:box.bottom, origin:e.currentTarget})
                  }
                }}
                title={path}
                aria-label={item.name}
                disabled={busy}
                aria-current={current === root + '/' + path ? 'page' : undefined}
                ref={(el) => {
                  if (el && item.directory && focusFolder.current === path) {
                    focusFolder.current = null
                    el.focus()
                    el.scrollIntoView?.({ block: 'nearest' })
                  }
                }}
                onClick={() => (item.directory ? select(path) : open(path, item.preview))}
              >
                <Icon name={item.directory ? (isOpen ? 'open' : 'folder') : fileIcon(item.preview)} />
                <span>{item.name}</span>
              </button>
              <button className="file-more" disabled={busy} aria-label={item.name + ' 的操作'} aria-haspopup="menu"
                onClick={e => {
                  const box = e.currentTarget.getBoundingClientRect()
                  props.menu({path, directory:item.directory, x:box.left, y:box.bottom, origin:e.currentTarget})
                }}><Icon name="more"/></button>
            </div>
            {item.directory && isOpen && <Tree {...props} parent={path} />}
          </li>
        )
      })}
    </ul>
  )
}

export function BookFiles(props: FileProps) {
  const { root, dir, setDir, draft, busy, begin, cancel } = props
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const tools = useRef<HTMLDivElement>(null)
  function reveal(path: string) {
    setExpanded((old) => {
      const next = new Set(old)
      let parent = ''
      for (const part of path.split('/').filter(Boolean)) {
        parent = parent ? parent + '/' + part : part
        next.add(parent)
      }
      return next
    })
  }
  useLayoutEffect(() => {
    reveal(dir)
  }, [dir])
  useLayoutEffect(() => {
    if (draft) reveal(draft.parent)
  }, [draft])
  function select(path: string) {
    cancel()
    setDir(path)
    reveal(path)
  }
  function toggle(path: string) {
    if (!expanded.has(path)) {
      select(path)
      return
    }
    cancel()
    // A hidden descendant must not remain the destination for the next creation.
    if (dir.startsWith(path + '/')) setDir(path.slice(0, Math.max(0, path.lastIndexOf('/'))))
    setExpanded((old) => {
      const next = new Set(old)
      next.delete(path)
      return next
    })
  }
  function cancelNaming() {
    cancel()
    tools.current?.querySelector<HTMLButtonElement>('[data-kind="' + draft?.kind + '"]')?.focus()
  }
  return (
    <div className="book-files">
      <div className="book-tree-head">
        <button className="book-root" onClick={() => select('')} title={root} disabled={busy}>
          <span>书籍根目录</span>
        </button>
        <div className="tree-tools" ref={tools}>
          {(['file', 'folder'] as const).map((kind) => {
            const label = kind === 'file' ? '新建文稿' : '新建文件夹'
            return (
              <button
                key={kind}
                data-kind={kind}
                disabled={busy}
                aria-label={label}
                title={label + ' · ' + (dir || basename(root))}
                onClick={() => begin(kind)}
              >
                <Icon name={kind === 'file' ? 'newPage' : 'newFolder'} />
              </button>
            )
          })}
        </div>
      </div>
      <Tree {...props} parent="" {...{ expanded, toggle, select, cancelNaming }} />
    </div>
  )
}
