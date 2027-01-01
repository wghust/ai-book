import { lazy, Suspense, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import type { Passage } from './ChatPane'
import { BookPicker, FileMenu, RenameDialog, type MenuTarget, type TreeTarget } from './BookControls'
import { BookHome } from './BookHome'
import type { CoverSession } from './cover'
import { BookStart } from './BookStart'
import { BookFiles, type EntryDraft, type Entry } from './BookPane'
import { useRuntimes } from './Runtimes'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { EditorView } from '@codemirror/view'
import { defaultFontSize, fontSizes, readFontSize, rememberFontSize, stepFontSize } from './editor/fontSize'
import { FilePreview, fileIcon, type PreviewFile, type PreviewKind } from './FilePreview'
import { PaneDivider, usePaneWidths } from './PaneDivider'
import type { Heading } from './editor/markdown'
import { basename, useDocuments, type Question, type FileDoc } from './useDocuments'
import { Outline } from './Outline'
import { FileStatusInfo } from './FileStatusInfo'
import { Icon, type IconName } from './Icon'
import './style.css'
import './start.css'

function Tool({
  icon,
  label,
  action,
  active,
  disabled,
}: {
  icon: IconName
  label: string
  action: () => void
  active?: boolean
  disabled?: boolean
}) {
  return (
    <button
      className="tool"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={action}
    >
      <Icon name={icon} />
    </button>
  )
}
function Prompt({ q }: { q: Question }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    el.querySelector<HTMLButtonElement>('.primary')?.focus()
    return () => el.close()
  }, [q])
  return (
    <dialog
      ref={ref}
      aria-labelledby="prompt-title"
      onCancel={(e) => {
        e.preventDefault()
        if (q.choices.some((c) => c.value === 'cancel')) q.answer('cancel')
      }}
    >
      <h2 id="prompt-title">{q.title}</h2>
      <p>{q.detail}</p>
      <div className="choices">
        {q.choices.map((c) => (
          <button className={c.primary ? 'primary' : ''} key={c.value} onClick={() => q.answer(c.value)}>
            {c.label}
          </button>
        ))}
      </div>
    </dialog>
  )
}
// Keep the tree and conversation independent of keystrokes without trapping old state.
const FileTree = memo(BookFiles)
const Assistant = memo(lazy(() => import('./ChatPanel').then(m => ({ default: m.ChatPanel }))))
const Editor = lazy(() => import('./editor/Editor').then(m => ({ default: m.Editor })))
const FindBar = lazy(() => import('./FindBar').then(m => ({ default: m.FindBar })))
function useAction<T extends unknown[], R>(fn: (...args: T) => R) {
  const ref = useRef(fn)
  useLayoutEffect(() => { ref.current = fn })
  return useCallback((...args: T) => ref.current(...args), [])
}

function App() {
  const [listing, setListing] = useState<{ revision: number; entries?: Entry[] }>({ revision: 0 })
  function refreshFiles() { setListing(list => ({ revision: list.revision + 1 })) }
  const { doc, edit, act, working, switching, question, ask, notice, setNotice, applyAgentEdit } = useDocuments(refreshFiles)
  const [fontSize, setFontSize] = useState(readFontSize)
  const [source, setSource] = useState(false)
  const [sidebar, setSidebar] = useState(true)
  const [focused, setFocused] = useState(false)
  const [standalone, setStandalone] = useState(false)
  const showSidebar = sidebar && !focused
  const [find, setFind] = useState(false)
  const [outline, setOutline] = useState<Heading[]>([])
  const [view, setView] = useState<EditorView | null>(null)
  const [excerpt, setExcerpt] = useState<Passage & { documentId: string }>()
  const consumeExcerpt = useCallback(() => setExcerpt(undefined), [])
  const [characters, setCharacters] = useState(0)
  const [cursor, setCursor] = useState(0)
  const [preview, setPreview] = useState<(PreviewFile & { autoPlay?: boolean }) | null>(null)
  const wasPreviewing = useRef(false)
  const [chosenRoot, setRoot] = useState('')
  const root = chosenRoot || doc?.book_root || ''
  const runtimes = useRuntimes()
  const [home, setHome] = useState('')
  const currentSession = useRef<CoverSession>()
  const onSession = useCallback((session: CoverSession) => { currentSession.current = session }, [])
  const [setup, setSetup] = useState(false)
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 850)
  const [docked, setDocked] = useState(true)
  const [overlay, setOverlay] = useState(false)
  const chatVisible = narrow ? overlay : docked
  const setChatVisible = narrow ? setOverlay : setDocked
  const showChat = chatVisible && !focused
  useEffect(() => {
    const media = window.matchMedia?.('(max-width:850px)')
    if (!media) return
    const resize = () => {
      setNarrow(media.matches)
      setOverlay(false)
    }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])
  const hideForPreview = !!preview && !!doc?.path
  const panes = usePaneWidths(showSidebar, showChat && !hideForPreview)
  const [tab, setTab] = useState<'files' | 'outline'>('files')
  const [dir, setDir] = useState('')
  const [creating, setCreating] = useState<EntryDraft | null>(null)
  const [entryPending, setEntryPending] = useState(false)
  const entryLock = useRef(false)
  const focusFolder = useRef<string | null>(null)
  const standaloneReady = !root && !!doc && (standalone || doc.path !== null || doc.revision > 0)
  const workspaceReady = !!root || standaloneReady
  const welcome = setup || !workspaceReady
  const hasEditor = !!doc && (!!doc.path || standaloneReady || doc.revision > 0)
  const plainText = /\.txt$/i.test(doc?.path ?? '')
  const editing = hasEditor && !preview
  const activePath = preview ? root + '/' + preview.relative : doc?.path ?? null
  const [history, setHistory] = useState<string[]>([])
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [renaming, setRenaming] = useState<TreeTarget | null>(null)
  useEffect(() => {
    let live = true
    const reload = () => invoke<string[]>('recent_books').then(paths => {
      if (live && Array.isArray(paths)) setHistory(h => [...new Set([...paths, ...h])])
    })
      .catch(e => setNotice('无法读取书籍历史：' + String(e)))
    void reload()
    window.addEventListener('focus', reload)
    return () => { live = false; window.removeEventListener('focus', reload) }
  }, [])
  function newWindow(path?: string) {
    void invoke('new_window', { root: path ?? null }).catch(e => setNotice('无法新建窗口：' + String(e)))
  }
  const launch = useRef(false)
  useEffect(() => {
    if (working || launch.current || !getCurrentWindow().label?.startsWith('book-')) return
    launch.current = true
    void invoke<string | null>('launch_book')
      .then(path => { if (path) void enterBook(null, path) })
      .catch(e => setNotice(String(e)))
  }, [working])
  function startDraft(text: string) {
    if (entryLock.current) return
    void act('new', undefined, () => {
      setStandalone(true)
      setRoot('')
      setDir('')
      setCreating(null)
      setPreview(null)
      setFind(false)
      setSource(false)
      setFocused(false)
      setSidebar(false)
      setSetup(false)
      setOverlay(false)
      if (text) edit(text)
    })
  }
  async function enterBook(name: string | null, recent?: string) {
    if (entryLock.current) return
    let picked = ''
    let entries: Entry[] = []
    let openingNotice = ''
    let initialPreview: PreviewFile | null = null
    await act(
      'book',
      async () => {
        const path = recent ? await invoke<string>('reopen_book', { root: recent }) : await invoke<string | null>('pick_book', { name })
        if (!path) return null
        picked = path
        entries = await invoke<Entry[]>('book_entries', { root: path, relative: '' })
        const first = entries.find((entry) => !entry.directory && !entry.preview)
        const asset = entries.find((entry) => entry.preview)
        if (!first && asset?.preview) initialPreview = { relative: asset.name, kind: asset.preview }
        if (first) {
          try {
            return await invoke<FileDoc>('book_doc', { root: path, relative: first.name, newName: null })
          } catch (e) {
            openingNotice = first.name + ' 打开失败：' + String(e)
          }
        }
        return invoke<FileDoc>('new_doc')
      },
      () => {
        setStandalone(false)
        setFocused(false)
        setPreview(initialPreview)
        setRoot(picked)
        setHistory(h => [picked, ...h.filter(p => p !== picked)])
        if (openingNotice) setNotice(openingNotice)
        setDir('')
        setCreating(null)
        setSetup(false)
        setSidebar(true)
        setTab('files')
        setFind(false)
        setListing(list => ({ revision: list.revision + 1, entries }))
      },
    )
  }
  function beginEntry(kind: 'file' | 'folder') {
    if (working || entryLock.current) return
    if (!root) {
      startDraft('')
      return
    }
    setFocused(false)
    setTab('files')
    setSidebar(true)
    setCreating({ kind, parent: dir })
  }
  function openEntry(relative: string, kind?: PreviewKind | null) {
    if (entryLock.current) return
    setFocused(false)
    setCreating(null)
    const parent = relative.split('/').slice(0, -1).join('/')
    if (kind) {
      setPreview({ relative, kind, autoPlay: true })
      setFind(false)
      setTab('files')
      setDir(parent)
      return
    }
    if (doc?.path === root + '/' + relative) {
      setPreview(null)
      setDir(parent)
      return
    }
    void act(
      'entry',
      () => invoke<FileDoc>('book_doc', { root, relative, newName: null }),
      () => {
        setPreview(null)
        setFind(false)
        setDir(parent)
      },
    )
  }
  async function addEntry(name: string) {
    if (!creating || working || entryLock.current) return
    const { kind, parent } = creating
    entryLock.current = true
    setEntryPending(true)
    try {
      if (kind === 'folder') {
        await invoke('book_folder', { root, relative: parent, name })
        const path = parent ? parent + '/' + name : name
        focusFolder.current = path
        setCreating(null)
        setDir(path)
        refreshFiles()
      } else {
        let failure: unknown
        await act(
          'entry',
          async () => {
            try {
              return await invoke<FileDoc>('book_doc', { root, relative: parent, newName: name })
            } catch (e) {
              failure = e
              return null
            }
          },
          () => {
            refreshFiles()
            setPreview(null)
            setCreating(null)
            setDir(parent)
            setFind(false)
          },
        )
        if (failure) throw failure
      }
    } finally {
      entryLock.current = false
      setEntryPending(false)
    }
  }
  async function copyEntry(target: TreeTarget, duplicate: boolean) {
    if (working || entryLock.current) return
    entryLock.current = true
    setEntryPending(true)
    try {
      const args = { root, relative: target.path }
      if (duplicate) {
        const name = await invoke<string>('duplicate_entry', args)
        refreshFiles()
        setNotice('已创建「' + name + '」')
      } else {
        await invoke('copy_entry', args)
        setNotice('已拷贝「' + basename(target.path) + '」，可在访达中粘贴')
      }
    } catch (e) { setNotice('拷贝失败：' + String(e)) }
    finally { entryLock.current = false; setEntryPending(false) }
  }
  async function changeEntry(target: TreeTarget, name?: string) {
    if (working || entryLock.current || name === basename(target.path)) return
    entryLock.current = true
    setEntryPending(true)
    const parent = target.path.split('/').slice(0,-1).join('/')
    const destination = name ? [parent, name].filter(Boolean).join('/') : null
    const contains = (relative: string) => relative === target.path || relative.startsWith(target.path + '/')
    const moved = (relative: string) => destination! + relative.slice(target.path.length)
    const documentPath = doc?.path?.startsWith(root + '/') ? doc.path.slice(root.length + 1) : null
    async function mutate() {
      const args = {root, relative:target.path}
      const entry = name ? await invoke<Entry>('rename_entry', {...args, name}) : (await invoke('trash_entry', args), null)
      if (preview && contains(preview.relative)) {
        const kind = target.directory ? preview.kind : entry?.preview
        setPreview(destination && kind ? {relative:moved(preview.relative), kind} : null)
      }
      setDir(d => contains(d) ? destination ? moved(d) : parent : d)
      setCreating(null)
      refreshFiles()
      return entry
    }
    try {
      if (!name && await ask('移到废纸篓？', '「' + basename(target.path) + '」' + (target.directory ? '及其所有内容' : '') + '将移到系统废纸篓，可在访达中恢复。', [
        {label:'取消', value:'cancel', primary:true}, {label:'移到废纸篓', value:'trash'}
      ]) !== 'trash') return
      if (documentPath && contains(documentPath)) {
        // The document transition protects unsaved edits before touching the filesystem.
        let warning = ''
        await act('entry', async () => {
          const entry = await mutate()
          if (destination) {
            const relative = moved(documentPath)
            if (/\.(md|markdown|txt)$/i.test(relative)) {
              try { return await invoke<FileDoc>('book_doc', {root, relative, newName:null}) }
              catch (e) { warning = '已重命名，但无法重新打开文稿：' + String(e) }
            } else if (entry?.preview && !preview) setPreview({relative, kind:entry.preview})
          }
          return invoke<FileDoc>('new_doc')
        }, () => { if (warning) setNotice(warning) })
      } else await mutate()
    } catch (e) { setNotice('操作未完成：' + String(e)) }
    finally { entryLock.current = false; setEntryPending(false) }
  }
  const treeActions = {
    open: useAction(openEntry), begin: useAction(beginEntry),
    cancel: useAction(() => setCreating(null)), submit: useAction(addEntry),
  }
  const applyEdit = useAction(applyAgentEdit)
  const reloadFiles = useAction(refreshFiles)
  // Restored and externally opened documents can be several directories deep.
  useEffect(() => {
    if (!preview && root && doc?.path?.startsWith(root + '/')) {
      setDir(
        doc.path
          .slice(root.length + 1)
          .split('/')
          .slice(0, -1)
          .join('/'),
      )
    }
  }, [root, doc?.path, preview])
  useEffect(() => {
    if (!workspaceReady) return
    const reload = refreshFiles
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [workspaceReady])
  const outlineVisible = showSidebar && editing && !plainText && (!root || tab === 'outline')
  useEffect(() => {
    if (!outlineVisible || !view || view.dom.parentNode === null) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      const { headings } = await import('./editor/markdown')
      if (cancelled) return
      setOutline(headings(view.state))
      setCursor(view.state.selection.main.head)
    }, 120)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [outlineVisible, view, doc?.text])
  function revealFile() {
    const args = preview ? { root, relative: preview.relative } : { id: doc?.id }
    void invoke('reveal_file', args).catch(reason => setNotice(String(reason)))
  }
  const dirty = editing && doc && doc.saved !== doc.revision
  const name = activePath ? basename(activePath) : root && !hasEditor ? basename(root) : basename(null)
  const route = useRef<(action: string) => void>(() => {})
  route.current = (action) => {
    if (question || menu || renaming || entryLock.current) return
    if (document.querySelector('dialog[open]') && !['leave', 'close'].includes(action)) return
    if (action === 'newWindow') return newWindow()
    if (action === 'copyFile' && !welcome) {
      if (!activePath) return setNotice('请先保存文稿或选择文件')
      const args = preview ? { root, relative: preview.relative } : { id: doc?.id }
      void invoke('copy_entry', args).then(() => setNotice('已拷贝「' + name + '」，可在访达中粘贴'))
        .catch(e => setNotice('拷贝失败：' + String(e)))
      return
    }
    if (action === 'find' && welcome) {
      const search = document.querySelector<HTMLInputElement>('.start-search input')
      search?.focus()
      search?.select()
      return
    }
    if (action === 'open' && welcome) {
      void enterBook(null)
      return
    }
    if (action === 'open') {
      setCreating(null)
      setSetup(true)
      return
    }
    if (action === 'new') {
      if (welcome) startDraft('')
      else beginEntry('file')
      return
    }
    if (welcome && action !== 'leave' && action !== 'close') return
    if (!editing && ['save', 'saveAs', 'mode', 'find'].includes(action)) return
    if (action === 'largerText') setFontSize((size) => stepFontSize(size, 1))
    else if (action === 'smallerText') setFontSize((size) => stepFontSize(size, -1))
    else if (action === 'defaultText') setFontSize(defaultFontSize)
    else if (action === 'mode' && !plainText) {
      setSource((s) => !s)
      view?.focus()
    } else if (action === 'focus' && editing) {
      setCreating(null)
      setFocused(value => !value)
      view?.focus()
    } else if (action === 'outline') {
      setCreating(null)
      setFocused(false)
      setSidebar(!showSidebar)
    } else if (action === 'find') {
      setFind(true)
      const field = document.querySelector<HTMLInputElement>('.find-bar input')
      field?.focus()
      field?.select()
    } else if (['save', 'saveAs', 'close', 'leave'].includes(action)) void act(action)
  }
  useEffect(() => {
    const sub = listen<string>('action', (e) => route.current(e.payload), { target: getCurrentWindow().label })
    void sub.catch((e) => setNotice(String(e)))
    return () => {
      void sub.then((stop) => stop()).catch(() => {})
    }
  }, [])
  useEffect(() => {
    if (doc)
      void getCurrentWindow()
        .setTitle((welcome ? '书架' : name + (dirty ? ' · 未保存' : '') + (root && activePath ? ' · ' + basename(root) : '')) + ' — Book')
        .catch((e) => setNotice(String(e)))
  }, [name, !!dirty, !!doc, root, activePath, welcome])
  useEffect(() => {
    rememberFontSize(fontSize)
  }, [fontSize])
  useLayoutEffect(() => {
    if (!preview) {
      view?.requestMeasure()
      if (wasPreviewing.current) view?.focus()
    }
    wasPreviewing.current = !!preview
  }, [view, fontSize, preview, focused, welcome])
  function jump(heading: Heading) {
    if (!view) return
    view.dispatch({
      selection: { anchor: heading.pos },
      scrollIntoView: true,
    })
    view.focus()
  }
  function chooseMode(value: boolean) {
    setSource(value)
    view?.focus()
  }
  const sidebarToggle = <Tool icon="outline" label="切换导航栏 ⇧⌘L"
    active={showSidebar} action={() => route.current('outline')} />
  const status = (
    <span className={'file-status' + (dirty ? ' dirty' : '')} role="status">
      <span className="status-icon">
        <Icon name={preview ? fileIcon(preview.kind) : dirty ? 'pen' : doc?.path ? 'check' : 'page'} />
      </span>
      {preview ? '只读预览' : dirty ? '未保存' : doc?.path ? '已保存到本机' : hasEditor ? '本地文稿' : '本地书籍'}
    </span>
  )
  return (
    <div onKeyDownCapture={e => {
      if ((e.target as HTMLElement).matches('textarea[aria-expanded="true"]') || e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229 || welcome || menu || creating || document.querySelector('dialog[open]')) return
      if (find) { setFind(false); view?.focus() }
      else if (focused) route.current('focus')
      else if (narrow && showChat && !hideForPreview) { setOverlay(false); view?.focus() }
      else return
      e.preventDefault()
      e.stopPropagation()
    }} style={panes.style} className={'workspace' + (showSidebar ? '' : ' outline-hidden') + (focused ? ' focused' : '') + (welcome ? ' choosing-book' : '')}>
      {welcome && (
        <BookStart
          home={setHome}
          newWindow={newWindow}
          draft={startDraft}
          history={history} reopen={p => p === root ? setSetup(false) : void enterBook(null, p)}
          runtimes={runtimes}
          busy={working}
          enter={enterBook}
          cancel={setup && (root || standaloneReady) ? () => setSetup(false) : undefined}
        />
      )}
      {workspaceReady && sidebar && (
        <aside id="book-navigation" aria-label="文稿导航">
          <div className="window-cap" data-tauri-drag-region>{showSidebar && sidebarToggle}</div>
          <div className="book-identity">
            <button className="brand" title="返回书籍工作区 ⌘O" aria-label="打开书籍工作区"
              disabled={working || entryPending} onClick={() => route.current('open')}>
              <img src="./book.svg" alt="" draggable={false} />
            </button>
            <BookPicker root={root} history={history} busy={working || entryPending} choose={p => void enterBook(null, p)} open={() => route.current('open')} />
          </div>
          {root && <button className="book-home-button" disabled={working || entryPending} onClick={() => setHome(root)}>
            <Icon name="notebook"/>书籍主页<Icon name="right"/>
          </button>}
          {root && (
            <div className="nav-tabs" role="group" aria-label="文稿导航方式">
              <button aria-pressed={tab === 'files'} onClick={() => setTab('files')}>
                文件
              </button>
              <button
                aria-pressed={tab === 'outline'}
                disabled={entryPending || !!preview || plainText}
                onClick={() => {
                  setCreating(null)
                  setTab('outline')
                }}
              >
                大纲
              </button>
            </div>
          )}
          {root && tab === 'files' ? (
            <div className="outline-scroll book-scroll">
              <FileTree
                key={root}
                root={root}
                current={activePath}
                refresh={listing.revision}
                rootEntries={listing.entries}
                busy={working || entryPending}
                {...treeActions}
                dir={dir}
                setDir={setDir}
                draft={creating}
                menu={setMenu} focusFolder={focusFolder}
              />
            </div>
          ) : (
            <>
              <h2>文稿大纲</h2>
              <div className="outline-scroll">
                {editing && !plainText && <Outline key={doc?.id} headings={outline} cursor={cursor} jump={jump} />}
              </div>
            </>
          )}
          {status}
        </aside>
      )}
      {!welcome && showSidebar && <PaneDivider side="left" {...panes.left} resize={panes.resize} />}
      {!welcome && showChat && !hideForPreview && <PaneDivider side="right" {...panes.right} resize={panes.resize} />}
      {workspaceReady && (
        <main className={preview ? 'previewing' : undefined} style={{ '--writing-size': fontSize + 'px' } as CSSProperties}>
          <header className="topbar" data-tauri-drag-region>
            {!showSidebar && sidebarToggle}
            {!showSidebar && !focused && <Tool icon="notebook" label="返回书籍工作区 ⌘O" action={() => route.current('open')} />}
            <div className="filename" data-tauri-drag-region="deep" title={activePath ?? root}>
              <Icon name={preview ? fileIcon(preview.kind) : hasEditor ? 'page' : 'open'} />
              <span>{name}</span>
              {dirty && <b aria-label="未保存" />}
            </div>
            <div className="toolbar-actions">
              <div className="tool-group">
                <Tool
                  icon="open"
                  label="打开当前文件所在文件夹"
                  disabled={working || entryPending || !activePath}
                  action={revealFile}
                />
                <Tool
                  icon="save"
                  label="保存文稿 ⌘S"
                  disabled={working || !editing}
                  action={() => route.current('save')}
                />
                <Tool
                  active={find}
                  icon="find"
                  label="查找 ⌘F"
                  disabled={!editing}
                  action={() => {
                    if (find) { setFind(false); view?.focus() }
                    else route.current('find')
                  }}
                />
                {editing && <Tool icon={focused ? 'unfocus' : 'focus'} active={focused}
                  label={focused ? '退出专注写作 Esc' : '专注写作 ⇧⌘F'} action={() => route.current('focus')} />}
              </div>
              {!plainText && !preview && <div className="mode-switch" role="group" aria-label="编辑模式">
                <button disabled={!editing} aria-pressed={!source} onClick={() => chooseMode(false)}>
                  写作
                </button>
                <button disabled={!editing} aria-pressed={source} onClick={() => chooseMode(true)}>
                  源码
                </button>
              </div>}
              {!hideForPreview && !focused && <Tool icon="inspector" label={chatVisible ? '收起 AI 对话' : '打开 AI 对话'}
                active={chatVisible} action={() => setChatVisible(!chatVisible)} />}
            </div>
          </header>
          {editing && find && <Suspense fallback={null}>
            <FindBar
              key={'find-' + (doc?.id ?? 'empty')}
              view={view}
              revision={doc?.revision ?? 0}
              close={() => {
                setFind(false)
                view?.focus()
              }}
            />
          </Suspense>}
          {preview && !welcome && <FilePreview key={activePath} root={root} file={preview} autoPlay={!!preview.autoPlay} />}
          {!hasEditor && !preview && (
            <div className="editor-empty">
              <Icon name="page" />
              <h2>选择一篇文稿</h2>
              <button className="primary" onClick={() => beginEntry('file')}>
                新建文稿
              </button>
            </div>
          )}
          {hasEditor && doc && <Suspense fallback={<div className="editor-empty" role="status">正在打开文稿…</div>}>
            <Editor
              key={doc.id}
              id={doc.id}
              initial={doc.text}
              path={doc.path}
              source={source}
              plainText={plainText}
              canEdit={() => !switching.current}
              onEdit={edit}
              onReady={setView}
              onQuote={passage => {
                setFocused(false)
                setChatVisible(true)
                setExcerpt({ ...passage, documentId: doc.id })
              }}
              onCount={setCharacters}
              onCursor={position => { if (outlineVisible) setCursor(position) }}
            />
          </Suspense>}
          <footer className={preview ? 'preview-footer footer-' + preview.kind : undefined}>
            {activePath && <FileStatusInfo key={activePath} root={root} relative={preview?.relative}
              id={doc?.id} refresh={listing.revision} />}

            {preview && hasEditor && <button className="back-to-document" onClick={() => setPreview(null)}><Icon name="back" />返回文稿</button>}
            {editing && view && <span className="char-count" title="非空白字符数，含源码标记">{characters.toLocaleString('zh-CN')} 字符</span>}
            {!showSidebar && status}
            {!preview && <label className="size-control" title="调整编辑字号">
              <span aria-hidden="true">Aa</span>
              <select
                aria-label="编辑字号"
                value={fontSize}
                onChange={(event) => {
                  setFontSize(Number(event.target.value))
                  view?.focus()
                }}
              >
                {fontSizes.map((size) => (
                  <option key={size} value={size}>
                    {size} px
                  </option>
                ))}
              </select>
            </label>}
            {!preview && <span className="format">
              {plainText ? '纯文本' : 'Markdown'} <span aria-hidden="true">·</span> UTF-8
            </span>}
          </footer>
        </main>
      )}
      {workspaceReady && <Suspense fallback={null}>
        <Assistant
          key={JSON.stringify([root, root ? null : doc?.path ?? (hasEditor ? doc?.id : null)])}
          {...{ root, runtimes, view, disabled: working || (hasEditor && !view), hidden: !showChat || hideForPreview, restored: !chosenRoot && !!root }}
          path={doc?.path ?? null}
          onSession={onSession}
          excerpt={excerpt?.documentId === doc?.id ? excerpt : undefined}
          consumeExcerpt={consumeExcerpt}
          documentId={doc?.id ?? ''}
          applyEdit={applyEdit}
          refreshFiles={reloadFiles}
          openFile={treeActions.open}
        />
      </Suspense>}
      {home && <BookHome key={home} root={home} active={home === root}
        session={currentSession.current} runtimes={runtimes}
        close={() => setHome('')} library={() => { setHome(''); setSetup(true) }}
        edit={() => {
          setHome('')
          if (home === root) setSetup(false)
          else void enterBook(null, home)
        }}
        newWindow={() => { setHome(''); newWindow(home) }}
      />}
      {notice && (
        <div className="notice" role="alert">
          {notice}
          <button aria-label="关闭提示" onClick={() => setNotice('')}>
            <Icon name="x" />
          </button>
        </div>
      )}
      {menu && <FileMenu target={menu} close={() => setMenu(null)} action={kind => {
        if (kind === 'reveal') void invoke('reveal_file', {root, relative:menu.path}).catch(e => setNotice(String(e)))
        if (kind === 'copy' || kind === 'duplicate') void copyEntry(menu, kind === 'duplicate')
        if (kind === 'rename') setRenaming(menu)
        if (kind === 'trash') void changeEntry(menu)
      }} />}
      {renaming && <RenameDialog target={renaming} cancel={() => setRenaming(null)} submit={name => {
        setRenaming(null); void changeEntry(renaming, name)
      }} />}
      {question && <Prompt q={question} />}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
