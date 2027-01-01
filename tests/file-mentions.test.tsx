// @vitest-environment jsdom
import { act, useState, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { test, expect, vi } from 'vitest'
import { mentionedBots, references, useFileMentions } from '../src/FileMentions'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

const bots = [
  { id: 'story', name: '剧本医生', intro: '剧情分析' },
  { id: 'character', name: '人物顾问', intro: '动机' },
  { id: 'editor', name: 'Editor', intro: '英文' },
  { id: 'editor-plus', name: 'Editor Pro', intro: '英文' },
]
test('only mentions outside quoted manuscript names address room members in order', () => {
  const question = '请@人物顾问、@剧本医生 和 @Editor Pro! @「对白/@Editor @剧本医生.md」 @人物顾问'
  expect(mentionedBots(question, bots)).toEqual(['character', 'story', 'editor-plus'])
  expect(references(question)).toEqual(['对白/@Editor @剧本医生.md'])
  expect(mentionedBots('mail@Editor.com @EditorPlus @剧本医生甲 @人物顾问', bots)).toEqual(['character'])
  expect(mentionedBots('@「草稿/@所有人，见」」修.txt」 @Editor', bots)).toEqual(['editor'])
  expect(mentionedBots('@我 @剧本医生', [])).toEqual([])
  expect(mentionedBots('@editor pro，检查。', bots)).toEqual(['editor-plus'])
  expect(mentionedBots('@Everyone Plus', [...bots, { id: 'plus', name: 'Everyone Plus' }])).toEqual(['plus'])
  expect(mentionedBots('＠所有人，请讲。', bots)).toEqual(bots.map((b) => b.id))
  expect(mentionedBots('@人物顾问 @everyone！', bots)).toEqual([
    'character',
    'story',
    'editor',
    'editor-plus',
  ])
})

function Field({ root, group }: { root: string; group: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const mentions = useFileMentions(root, field, text, setText, group ? bots : undefined)
  return (
    <>
      <button title="@" onClick={mentions.trigger}>
        @
      </button>
      {mentions.list}
      <textarea
        value={text}
        ref={field}
        onChange={(e) => {
          setText(e.target.value)
          mentions.inspect(e.target.value, e.target.selectionStart)
        }}
        onKeyDown={mentions.keyboard}
        onBlur={mentions.close}
      />
    </>
  )
}

test('mention choices, IME handling and file lookup work in the group, private and document scopes', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.mocked(invoke).mockResolvedValue(['目录/场次 1.md', '目录/人物顾问.txt'])
  const host = document.createElement('div')
  document.body.append(host)
  const ui = createRoot(host)
  const render = (root: string, group: boolean) =>
    act(async () => ui.render(<Field key={root + group} root={root} group={group} />))
  const field = () => host.querySelector('textarea')!
  const options = () =>
    Array.from(host.querySelectorAll('[role=option]'), (e) => e.getAttribute('aria-label'))
  const pick = (option: string) =>
    act(async () => host.querySelector<HTMLButtonElement>('[aria-label="' + option + '"]')!.click())
  function fill(value: string) {
    return act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), value)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  function press(key: string, opt: KeyboardEventInit = {}) {
    return act(async () => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opt }))
    })
  }
  try {
    await render('/剧本', true)
    await fill('请')
    expect(invoke).not.toHaveBeenCalled()
    await fill('请@')
    expect(options()).toEqual([
      '@剧本医生',
      '@人物顾问',
      '@Editor',
      '@Editor Pro',
      '@所有人',
      '目录/场次 1.md',
      '目录/人物顾问.txt',
    ])
    await fill('请@人')
    expect(options()).toEqual(['@人物顾问', '@所有人', '目录/人物顾问.txt'])
    await fill('请@人物')
    expect(invoke).toHaveBeenCalledTimes(1)
    await press('Enter', { isComposing: true })
    expect(options()).toHaveLength(2)
    await press('Enter')
    expect(field().value).toBe('请@人物顾问 ')
    expect(document.activeElement).toBe(field())
    expect(options()).toEqual([])
    await fill(field().value + '检查')
    expect(options()).toEqual([])
    await act(async () => host.querySelector<HTMLButtonElement>('[title="@"]')!.click())
    await pick('目录/场次 1.md')
    expect(field().value).toBe('请@人物顾问 检查 @「目录/场次 1.md」 ')
    expect(references(field().value)).toEqual(['目录/场次 1.md'])
    await fill(field().value + '@剧')
    await press('Tab')
    expect(mentionedBots(field().value, bots)).toEqual(['character', 'story'])
    await render('/剧本', false)
    await fill('@')
    expect(options()).toEqual(['目录/场次 1.md', '目录/人物顾问.txt'])
    await press('ArrowUp')
    await press('Enter')
    expect(field().value).toBe('@「目录/人物顾问.txt」 ')
    await render('', true)
    vi.mocked(invoke).mockClear()
    await fill('@every')
    expect(options()).toEqual(['@所有人'])
    await press('Enter')
    expect(field().value).toBe('@所有人 ')
    await fill('@')
    await press('Escape')
    expect(options()).toHaveLength(0)
    expect(invoke).not.toHaveBeenCalled()
  } finally {
    act(() => ui.unmount())
    host.remove()
  }
})
