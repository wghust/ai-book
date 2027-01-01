// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { useDocuments } from '../src/useDocuments'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
let model: ReturnType<typeof useDocuments>
let root: ReturnType<typeof createRoot>
const call = vi.mocked(invoke)
const blank = { id: 'session', text: '', path: null, revision: 0 }
function Harness() { model = useDocuments(); return null }
beforeEach(() => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true})
  call.mockReset()
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))
async function mount() { await act(async () => root.render(<Harness/>)) }

test('newer input stays dirty after an older save completes', async () => {
  let finish!: (value: unknown) => void
  call.mockImplementation(async cmd => {
    if (cmd === 'list_drafts') return []
    if (cmd === 'new_doc') return blank
    if (cmd === 'save_doc') return new Promise(resolve => { finish = resolve })
  })
  await mount()
  act(() => model.edit('目标'))
  let saving!: Promise<void>
  act(() => { saving = model.act('save') })
  act(() => model.edit('目标与行动'))
  await act(async () => { finish({path:'/计划.md',warning:null}); await saving })
  expect(model.doc).toMatchObject({text:'目标与行动',revision:2,saved:1,path:'/计划.md'})
})

test('cancelling path choice during quit keeps the document and live draft', async () => {
  call.mockImplementation(async cmd => cmd === 'list_drafts' ? [] : cmd === 'new_doc' ? blank : null)
  await mount()
  act(() => model.edit('草稿'))
  let leaving!: Promise<void>
  act(() => { leaving = model.act('leave') })
  await act(async () => { model.question!.answer('save'); await leaving })
  expect(model.doc?.text).toBe('草稿')
  expect(call.mock.calls.map(c => c[0])).not.toContain('release_doc')
  expect(call.mock.calls.map(c => c[0])).not.toContain('finish_exit')
})

test('unreadable draft does not hide another restorable document', async () => {
  call.mockImplementation(async (cmd, args) => {
    if (cmd === 'list_drafts') return ['broken','valid']
    if (cmd === 'recover_doc' && (args as {id:string}).id === 'broken') throw Error('invalid record')
    return {...blank,id:'valid',text:'待评审',revision:7}
  })
  await mount()
  expect(model.question?.title).toContain('恢复')
  await act(async () => model.question!.answer('restore'))
  expect(model.doc).toMatchObject({id:'valid',text:'待评审',saved:-1})
  expect(model.notice).toContain('暂不可读')
})

test('cancelling a tree switch preserves the edited file and creates no candidate', async () => {
  call.mockImplementation(async cmd => cmd === 'list_drafts' ? [] : blank)
  await mount()
  act(() => model.edit('保留当前修改'))
  const create = vi.fn(), attached = vi.fn()
  let task!: Promise<void>
  act(() => { task=model.act('entry',create,attached) })
  await act(async () => {model.question!.answer('cancel'); await task})
  expect(create).not.toHaveBeenCalled()
  expect(attached).not.toHaveBeenCalled()
  expect(model.doc?.text).toBe('保留当前修改')
})

test('AI saves the dirty editor snapshot and refuses to overwrite newer typing', async () => {
  const path='/book/规划.md'
  call.mockImplementation(async cmd => cmd==='list_drafts'?[]:cmd==='save_doc'?{path,warning:null}:{...blank,path})
  await mount()
  act(()=>model.edit('未保存正文'))
  const replace=vi.fn(()=>model.edit('未保存正文与 AI 新段落'))
  await expect(model.applyAgentEdit('session',path,'旧版',replace)).rejects.toThrow('已变化')
  expect(replace).not.toHaveBeenCalled()
  await act(async()=> model.applyAgentEdit('session',path,'未保存正文',replace))
  expect(model.doc).toMatchObject({revision:2,saved:2,text:'未保存正文与 AI 新段落'})
})
