import { useRef, useState } from 'react'
import { BookCover } from './BookHome'
import { ChatDialog } from './ChatDialog'
import { Icon } from './Icon'
import { RuntimeManager, type RuntimeStore } from './Runtimes'
import { basename } from './useDocuments'

const templates = [
  { title: '空白文稿', icon: 'new', body: '' },
  { title: '项目计划', icon: 'plan', body: '# 项目计划\n\n## 目标与衡量标准\n\n\n## 里程碑\n\n| 阶段 | 交付物 | 负责人 | 时间 |\n| --- | --- | --- | --- |\n| 启动 | | | |\n| 验收 | | | |\n\n## 风险与应对\n\n\n## 下一步\n\n- [ ] 明确分工\n- [ ] 确认排期\n' },
  { title: '会议记录', icon: 'discuss', body: '# 会议记录\n\n日期：\n\n参会人：\n\n## 议题\n\n\n## 决定\n\n\n## 跟进事项\n\n| 任务 | 负责人 | 截止时间 |\n| --- | --- | --- |\n| | | |\n' },
  { title: '故事大纲', icon: 'feather', body: '# 故事大纲\n\n## 一句话梗概\n\n\n## 人物与动机\n\n\n## 开端\n\n\n## 转折\n\n\n## 高潮与结局\n\n' },
] as const

type Props = {
  home?: (path: string) => void
  newWindow?: (path?: string) => void
  history: string[]
  reopen: (path: string) => void
  runtimes: RuntimeStore
  enter: (name: string | null) => void
  draft: (text: string) => void
  cancel?: () => void
  busy: boolean
}

export function BookStart({ home, newWindow, runtimes, history, reopen, enter, draft, cancel, busy }: Props) {
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [settings, setSettings] = useState(false)
  const [recentOnly, setRecentOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [grid, setGrid] = useState(true)
  const scroll = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const keyword = query.trim().normalize().toLowerCase()
  const matches = (value: string) => value.normalize().toLowerCase().includes(keyword)
  const books = history.filter(matches)
  const pages = recentOnly ? [] : templates.filter(t => matches(t.title))
  function showRecent(value: boolean) {
    setQuery('')
    setRecentOnly(value)
    scroll.current?.scrollTo?.(0, 0)
  }
  function create() {
    if (busy || !name.trim()) return
    setCreating(false)
    enter(name.trim())
  }
  return (
    <section className="book-start" aria-label="打开工作区">
      <div className="start-sidebar">
        <div className="window-cap" data-tauri-drag-region="deep" />
        <div className="app-name" data-tauri-drag-region="deep"><img src="./book.svg" draggable={false} alt=""/>Book</div>
        <nav aria-label="书籍工作区">
          {cancel && <button disabled={busy} onClick={cancel}><Icon name="back"/>返回文稿</button>}
          <button aria-current={!recentOnly ? 'page' : undefined} onClick={() => showRecent(false)}><Icon name="compose"/>开始写作</button>
          <button aria-current={recentOnly ? 'page' : undefined} onClick={() => showRecent(true)}><Icon name="history"/>最近打开</button>
          {newWindow && <button title="新建窗口 ⇧⌘N" onClick={() => newWindow()}><Icon name="window"/>新建窗口</button>}
          <h2>书籍</h2>
          <button onClick={() => setCreating(true)} disabled={busy}><Icon name="newFolder"/>新建书籍</button>
          <button disabled={busy} onClick={() => enter(null)} title="打开已有文件夹… ⌘O"><Icon name="folder"/>打开已有文件夹…</button>
        </nav>
        <button className="start-settings" onClick={() => setSettings(true)} aria-label="全局运行器设置"><Icon name="gear"/>运行器设置</button>
      </div>
      <div className="welcome">
        <header data-tauri-drag-region>
          <h1 data-tauri-drag-region>{recentOnly ? '最近打开' : '开始写作'}</h1>
          <label className="start-search" title="搜索 ⌘F">
            <Icon name="find"/>
            <input ref={search} aria-label="搜索工作区" placeholder={recentOnly ? '搜索书籍' : '搜索模板或书籍'} value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur() }
                if (e.key === 'Enter' && !busy && keyword && pages.length + books.length === 1) {
                  if (pages.length) draft(pages[0].body)
                  else reopen(books[0])
                }
              }}/>
            {query && <button aria-label="清除搜索" onClick={() => { setQuery(''); search.current?.focus() }}><Icon name="x"/></button>}
          </label>
        </header>
        <div className="library" ref={scroll}>
          {!!pages.length && <section>
            <h2>文稿模板</h2>
            <div className="templates">
              {pages.map(t => <button key={t.title} className={t.icon === 'new' ? 'quick-start' : undefined}
                aria-label={t.title} aria-keyshortcuts={t.icon === 'new' ? 'Meta+N' : undefined}
                title={t.icon === 'new' ? '空白文稿 ⌘N' : '使用' + t.title + '模板'} disabled={busy} onClick={() => draft(t.body)}>
                <TemplateSheet page={t}/>
                {t.title}
              </button>)}
            </div>
          </section>}
          {(!keyword || !!books.length) && <section className="recent-section">
            <div className="recent-heading">
              <h2>{recentOnly ? '书籍' : '最近打开'}</h2>
              {!!books.length && <div role="group" aria-label="书籍视图" className="view-switch">
                <button aria-pressed={!grid} title="列表视图" aria-label="列表视图" onClick={() => setGrid(false)}><Icon name="list"/></button>
                <button aria-pressed={grid} title="图标视图" aria-label="图标视图" onClick={() => setGrid(true)}><Icon name="grid"/></button>
              </div>}
            </div>
            {books.length ? <div className={'book-picker recents' + (grid ? ' grid' : '')}>
              {books.map(path => <div className="shelf-item" key={path}>
                <button className="shelf-open" aria-label={basename(path)} title={path} disabled={busy} onClick={() => reopen(path)}>
                  <BookCover root={path}/>
                  <span className="book-label"><strong>{basename(path)}</strong><small>{path}</small></span>
                </button>
                {(home || newWindow) && <div className="shelf-actions">
                  {home && <button title="书籍主页与封面" aria-label={basename(path) + ' 的书籍主页'} disabled={busy}
                    onClick={() => home(path)}><Icon name="image"/>封面</button>}
                  {newWindow && <button title="在新窗口打开" aria-label={'在新窗口打开 ' + basename(path)} disabled={busy}
                    onClick={() => newWindow(path)}><Icon name="window"/>新窗口</button>}
                </div>}
              </div>)}
            </div> : <div className="library-empty">
              <span className="mac-folder" aria-hidden="true"/>
              <strong>还没有打开过书籍</strong>
              <button disabled={busy} onClick={() => enter(null)}>打开文件夹…</button>
            </div>}
          </section>}
          {keyword && !pages.length && !books.length && <div className="library-empty" role="status">
            <Icon name="find"/><strong>没有匹配的{recentOnly ? '书籍' : '模板或书籍'}</strong>
            <button onClick={() => { setQuery(''); search.current?.focus() }}>清除搜索</button>
          </div>}
        </div>
      </div>
      {creating && <ChatDialog title="新建书籍" close={() => setCreating(false)}>
        <div className="new-book">
          <label>书籍名称
            <input value={name} placeholder="未命名书籍" disabled={busy} onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) create() }} />
          </label>
          <div className="choices">
            <button onClick={() => setCreating(false)}>取消</button>
            <button className="primary" disabled={busy || !name.trim()} onClick={create}>创建书籍…</button>
          </div>
        </div>
      </ChatDialog>}
      {settings && <ChatDialog title="全局运行器设置" close={() => setSettings(false)}>
        <RuntimeManager store={runtimes} />
      </ChatDialog>}
    </section>
  )
}

function TemplateSheet({ page }: { page: typeof templates[number] }) {
  const sections = page.body.split('\n').filter(line => line.startsWith('## ')).slice(0, 3)
  return <span className={'sheet sheet-' + page.icon} aria-hidden="true">
    {page.icon === 'new' ? <Icon name="new"/> : <>
      <b>{page.title}</b>
      {page.icon === 'feather' && <i className="story-art"/>}
      {sections.map((line, i) => <span className="sheet-section" key={line}>
        <em>{line.slice(3)}</em>
        {page.icon === 'plan' && i === 1 ? <i className="timeline"/> : <i className="text-lines"/>}
      </span>)}
    </>}
  </span>
}
