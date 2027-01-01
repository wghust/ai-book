import { useEffect, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ChatDialog } from './ChatDialog'
import { coverPreview, coverRequest, coverSource, coverSvg, uploadedCover, type CoverSession } from './cover'
import { basename } from './useDocuments'
import { Icon } from './Icon'
import { ModelPicker } from './ModelPicker'
import { RuntimeManager, type RuntimeStore } from './Runtimes'
import type { RunEvent } from './runActivity'
import './assistant.css'
import './covers.css'

const colors = ['#38536c', '#23605c', '#994938', '#664d6e', '#865e32', '#354f41']

export function BookCover({ root, preview }: { root: string; preview?: string }) {
  const [image, setImage] = useState('')
  useEffect(() => {
    let live = true
    let version = 0
    function load() {
      const request = ++version
      void invoke<string | null>('book_cover', { root })
        .then(url => { if (live && request === version) setImage(url ?? '') }).catch(() => {})
    }
    load()
    window.addEventListener('focus', load)
    const saved = (event: Event) => {
      const detail = (event as CustomEvent<{ root: string; image: string }>).detail
      if (detail.root === root) { version++; setImage(detail.image) }
    }
    window.addEventListener('cover-saved', saved)
    return () => {
      live = false
      window.removeEventListener('focus', load)
      window.removeEventListener('cover-saved', saved)
    }
  }, [root])
  const hue = Array.from(root).reduce((n, c) => n + c.charCodeAt(0), 0) % colors.length
  const url = preview || image
  return <span className="book-jacket" style={{ backgroundColor: colors[hue] }} aria-hidden="true">
    {url ? <img src={url} alt="" draggable={false}/> : <span className="cloth">
      <b>{basename(root)}</b><i/><em>BOOK</em>
    </span>}
  </span>
}

type HomeProps = {
  root: string
  active: boolean
  session?: CoverSession
  runtimes: RuntimeStore
  close: () => void
  library: () => void
  edit: () => void
  newWindow: () => void
}

export function BookHome({ root, active, session, runtimes, close, library, edit, newWindow }: HomeProps) {
  const [source] = useState(() => coverSource(root, active ? session : undefined))
  const [include, setInclude] = useState(!!source.history.length)
  const [runtime, select] = useState(source.session?.runtime)
  const enabled = runtimes.rows.filter(r => r.enabled && r.executable)
  const profile = enabled.find(r => r.id === runtime) ?? enabled[0]
  const [model, setModel] = useState(source.session?.model ?? '')
  const [brief, setBrief] = useState('')
  const [settings, showSettings] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const [saved, setSaved] = useState(false)
  const job = useRef<string>()
  const picker = useRef<HTMLInputElement>(null)
  const busy = !!status
  const selectedModel = profile?.kind === 'dsh' || profile?.id !== runtime ? '' : model
  function stop() {
    const id = job.current
    job.current = undefined
    if (id) void invoke('cancel_agent', { id }).catch(() => {})
  }
  useEffect(() => stop, [])
  async function generate() {
    if (busy || !profile) return
    const id = crypto.randomUUID()
    job.current = id
    setStatus('正在准备封面…')
    setError('')
    setSaved(false)
    try {
      const channel = new Channel<RunEvent>()
      channel.onmessage = event => {
        if (job.current !== id) return
        if (event.kind === 'stage') setStatus(event.text)
        if (event.kind === 'delta') setStatus('正在绘制封面…')
      }
      const { text } = await invoke<{text:string}>('run_agent', {
        id, agent: profile.id, root: active ? root : null, onDelta: channel,
        context: {
          cover: true, model: selectedModel || null, direct: false, file: '', document: '',
          selection: '', whole: false, history: include ? source.history : [], request: coverRequest(root, brief),
        },
      })
      if (job.current !== id) return
      const url = await coverPreview(coverSvg(text))
      if (job.current === id) setPreview(url)
    } catch (e) {
      if (job.current === id) setError(String(e))
    } finally {
      if (job.current === id) { job.current = undefined; setStatus('') }
    }
  }
  async function upload(file: File) {
    setError('')
    setSaved(false)
    setStatus('正在读取图片…')
    try { setPreview(await uploadedCover(file)) }
    catch (e) { setError(String(e)) }
    finally { setStatus('') }
  }
  async function save() {
    setStatus('正在保存…')
    setError('')
    try {
      await invoke('save_cover', { root, image: preview })
      window.dispatchEvent(new CustomEvent('cover-saved', { detail: { root, image: preview } }))
      setSaved(true)
    } catch (e) { setError(String(e)) }
    finally { setStatus('') }
  }
  return <ChatDialog title="书籍主页" close={close}>
    <div className="book-home">
      <div className="book-display">
        <BookCover root={root} preview={preview}/>
        <input hidden type="file" accept="image/jpeg,image/png,image/webp" ref={picker} onChange={e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void upload(file)
        }}/>
        <button disabled={busy} onClick={() => picker.current?.click()}><Icon name="image"/>上传封面</button>
        <small>PNG、JPEG、WebP · 居中裁切</small>
      </div>
      <div className="cover-controls">
        <h3>{basename(root)}</h3>
        <small className="book-location" title={root}>{root}</small>
        <div className="book-links">
          <button disabled={busy} onClick={edit}><Icon name="pen"/>{active ? '继续写作' : '打开书籍'}</button>
          <button disabled={busy} onClick={newWindow}><Icon name="window"/>在新窗口打开</button>
        </div>
        <h4>对话生成封面</h4>
        <div className="cover-runtime">
          {profile ? <>
            <select aria-label="封面运行器" disabled={busy} value={profile.id}
              onChange={e => { select(e.target.value); setModel('') }}>
              {enabled.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <ModelPicker key={profile.id} runtime={profile} model={selectedModel}
              onSelect={value => { select(profile.id); setModel(value) }} busy={busy}/>
          </> : <small>{runtimes.busy ? '正在查找运行器…' : '请先启用本地运行器'}</small>}
          <button disabled={busy} title="运行器设置" aria-label="封面运行器设置" onClick={() => showSettings(true)}><Icon name="gear"/></button>
        </div>
        {source.history.length > 0 ? <label className="cover-history">
          <input type="checkbox" disabled={busy} checked={include} onChange={e => setInclude(e.target.checked)}/>
          结合「{source.session?.name}」最近 {source.history.length} 条消息
        </label> : <small>还没有对话，可根据书名和下方描述生成。</small>}
        <textarea aria-label="封面要求" rows={3} value={brief} disabled={busy}
          placeholder="描述画面与风格，例如雨夜的街巷、暖黄窗光、木刻版画"
          onChange={e => setBrief(e.target.value)} />
        <div className="cover-generate">
          {job.current ? <button onClick={() => { stop(); setStatus('') }}><Icon name="stop"/>停止生成</button> :
            <button disabled={busy || !profile || runtimes.busy} onClick={generate}><Icon name="spark"/>{preview ? '重新生成' : '生成封面'}</button>}
          <small role="status">{status || (saved ? '封面已保存' : preview ? '预览中，尚未保存' : '矢量插画 · 2∶3')}</small>
        </div>
        {error && <div role="alert">{error}</div>}
      </div>
    </div>
    <div className="choices home-actions">
      <button disabled={busy} onClick={library}>返回书架</button>
      {preview && !saved && <button disabled={busy} onClick={() => { setPreview(''); setError('') }}>取消预览</button>}
      <button className="primary" disabled={busy || !preview || saved} onClick={save}>保存封面</button>
    </div>
    {settings && <ChatDialog title="全局运行器设置" close={() => showSettings(false)}>
      <RuntimeManager store={runtimes}/>
    </ChatDialog>}
  </ChatDialog>
}
