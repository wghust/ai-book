import type { Text } from '@codemirror/state'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

export type FileDoc = { book_root?: string | null; id: string; path: string | null; text: string; revision: number }
// Retain immutable CodeMirror snapshots until an IPC call needs a string.
type Session = Omit<FileDoc, 'text'> & { text: string | Text; saved: number }
type Choice = { label: string; value: string; primary?: boolean }
export type Question = { title: string; detail: string; choices: Choice[]; answer: (value: string) => void }
export const basename = (path: string | null) => path?.split('/').pop() || '未命名文稿'

export function useDocuments(onSaved?: () => void) {
  const current = useRef<Session | null>(null)
  const [doc, setDoc] = useState<Session | null>(null)
  const [question, setQuestion] = useState<Question | null>(null)
  const [notice, setNotice] = useState('')
  const [working, setWorking] = useState(true)
  const busy = useRef(true)
  const switching = useRef(false)
  const timers = useRef<{ idle?: number; maximum?: number }>({})

  function clearTimers() {
    window.clearTimeout(timers.current.idle)
    window.clearTimeout(timers.current.maximum)
    timers.current = {}
  }
  function publish(s: Session) { current.current = s; setDoc({ ...s }) }
  function attach(file: FileDoc) {
    clearTimers()
    publish({ ...file, saved: file.revision > 0 ? -1 : 0 })
    setNotice('')
  }
  function ask(title: string, detail: string, choices: Choice[]): Promise<string> {
    return new Promise(resolve => setQuestion({ title, detail, choices, answer(value) { setQuestion(null); resolve(value) } }))
  }
  async function flushDraft() {
    clearTimers()
    const s = current.current
    if (!s || s.saved === s.revision) return
    try { await invoke('write_draft', { id: s.id, text: s.text.toString(), revision: s.revision }) }
    catch (e) { if (current.current?.id === s.id) setNotice('恢复草稿暂存失败：' + String(e)) }
  }
  function edit(text: string | Text) {
    const s = current.current
    if (!s) return
    publish({ ...s, text, revision: s.revision + 1 })
    window.clearTimeout(timers.current.idle)
    timers.current.idle = window.setTimeout(flushDraft, 1000)
    timers.current.maximum ??= window.setTimeout(flushDraft, 5000)
  }
  useEffect(() => {
    async function start() {
      try {
        const ids = await invoke<string[]>('list_drafts')
        const unavailable: string[] = []
        for (const id of ids) {
          let recovered: FileDoc
          try { recovered = await invoke<FileDoc>('recover_doc', { id }) }
          catch (err) { unavailable.push(String(err)); continue }
          const choice = await ask('恢复上次的文稿？', basename(recovered.path) + ' 有一份本地草稿。', [
            { label: '丢弃草稿', value: 'discard' }, { label: '恢复文稿', value: 'restore', primary: true },
          ])
          if (choice === 'restore') {
            attach(recovered)
            if (unavailable.length) setNotice('另有草稿暂不可读：' + unavailable.join('、'))
            return
          }
          await invoke('release_doc', { id })
        }
        attach(await invoke<FileDoc>('new_doc'))
        if (unavailable.length) setNotice('部分草稿暂不可读：' + unavailable.join('、'))
      } catch (e) {
        const reason = String(e)
        try { attach(await invoke<FileDoc>('new_doc')) } finally { setNotice('启动时遇到问题：' + reason) }
      } finally { busy.current = false; setWorking(false) }
    }
    void start().catch(e => setNotice(String(e)))
    return clearTimers
  }, [])

  async function save(copy: boolean): Promise<boolean> {
    const snapshot = current.current
    if (!snapshot) return false
    try {
      const result = await invoke<{ path: string; warning: string | null } | null>('save_doc', { id: snapshot.id, text: snapshot.text.toString(), revision: snapshot.revision, asCopy: copy })
      if (!result) return false
      const latest = current.current!
      publish({ ...latest, path: result.path, saved: snapshot.revision })
      onSaved?.()
      setNotice(result.warning ?? '')
      if (latest.revision === snapshot.revision) clearTimers()
      return true
    } catch (e) {
      if (String(e) !== 'CONFLICT') throw e
      const choice = await ask('磁盘上的文稿已变化', '文件可能已被其他编辑器修改或删除。当前编辑内容仍在这里。', [
        { label: '取消', value: 'cancel' }, { label: '另存副本…', value: 'copy', primary: true },
      ])
      return choice === 'copy' ? save(true) : false
    }
  }
  async function applyAgentEdit(id: string, path: string | null, original: string, replace: () => void) {
    const session = current.current
    if (busy.current || !session || session.id !== id || session.path !== path || session.text.toString() !== original) {
      throw Error('文稿在生成期间已变化。保留了当前版本，可以基于最新正文重试。')
    }
    busy.current = true
    setWorking(true)
    try {
      replace()
      const changed = current.current!
      if (!path) { await flushDraft(); return }
      // Save this editor transaction, including earlier unsaved input, with the same disk conflict check.
      const result = await invoke<{path:string;warning:string|null}>('save_doc', {
        id, text:changed.text.toString(), revision:changed.revision, asCopy:false,
      })
      if (!result) throw Error('修改已在编辑器中，请手动保存。')
      const latest = current.current!
      publish({...latest,saved:changed.revision})
      if (latest.revision === changed.revision) clearTimers()
      onSaved?.()
      if (result.warning) setNotice(result.warning)
    } catch(e) {
      if (String(e)==='CONFLICT') throw Error('磁盘文件已变化。AI 修改已留在编辑器中，可另存副本。')
      throw e
    } finally {
      setWorking(false)
      busy.current=false
    }
  }
  async function mayLeave() {
    const s = current.current
    if (!s || s.saved === s.revision) return true
    const choice = await ask('保存当前修改？', '「' + basename(s.path) + '」含有尚未保存的内容。', [
      { label: '取消', value: 'cancel' }, { label: '放弃修改', value: 'discard' }, { label: '保存', value: 'save', primary: true },
    ])
    if (choice === 'save') return (await save(false)) && current.current?.saved === current.current?.revision
    return choice === 'discard'
  }
  async function act(action: string, prepare?: () => Promise<FileDoc | null>, onAttach?: () => void) {
    if (busy.current) return
    busy.current = true
    switching.current = action !== 'save' && action !== 'saveAs'
    setWorking(true)
    let candidate: FileDoc | null = null
    try {
      if (action === 'save' || action === 'saveAs') { await save(action === 'saveAs'); return }
      if (action === 'open') {
        candidate = await invoke<FileDoc | null>('open_doc')
        if (!candidate) return
      }
      if (!(await mayLeave())) return
      if (prepare) {
        candidate = await prepare()
        if (!candidate) return
      } else if (action === 'new') candidate = await invoke<FileDoc>('new_doc')
      // A preceding Save may have changed the file selected in the open dialog.
      if (candidate?.path && candidate.path === current.current?.path) {
        const fresh = await invoke<FileDoc>('refresh_doc', { id: candidate.id })
        candidate = fresh
      }
      const old = current.current
      if (old) await invoke('release_doc', { id: old.id })
      clearTimers()
      if (candidate) { attach(candidate); candidate = null; onAttach?.() }
      else if (action === 'leave' || action === 'close') { current.current = null; await invoke('finish_exit', { quit: action === 'leave' }) }
    } catch (e) { setNotice('操作未完成：' + String(e)) }
    finally {
      if (candidate) await invoke('release_doc', { id: candidate.id }).catch(e => setNotice(String(e)))
      busy.current = false; switching.current = false; setWorking(false)
    }
  }
  return { doc, working, notice, setNotice, question, ask, edit, act, switching, applyAgentEdit }
}
