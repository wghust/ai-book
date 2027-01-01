import { readConversation } from './conversation'
import type { CoverSession } from './cover'
export { readConversation } from './conversation'
import { Icon, type IconName } from './Icon'
import { ReplyText } from './ReplyText'
import { RunProgress, type RunTrace } from './RunProgress'
import { completed, progress, separateFocus, type RunEvent } from './runActivity'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { EditorSelection, Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import { parseReply, streamingText, type FileAction } from './agentReply'
import type { Bot, Skill } from './WritingBots'
import { BotAvatar } from './BotAvatar'
import type { Runtime } from './Runtimes'
import {
  assignedSkills,
  directions,
  groupDirections,
  nextSpeaker,
  planTurn,
  runtimeFor,
  splitHandoff,
  type Discussion,
  type Participant,
  type Quoted,
} from './discussion'
import { references, useFileMentions } from './FileMentions'
import { basename } from './useDocuments'

export type Passage = { from: number; text: string }
type Coverage = { complete: Record<string, string>; excerpts: string[]; skipped: string[] }
type Answer = { text: string; coverage: Coverage }
export type Message = {
  file?: string
  whole?: boolean
  speaker?: string
  member?: Participant
  skills?: string[]
  quote?: Quoted
  handoff?: string
  respondingTo?: string
  evidence?: { full: number; excerpts: string[]; skipped: string[] }
  role: 'user' | 'assistant'
  text: string
  excerpt?: string
  target?: Passage
  applied?: Passage
  actions?: FileAction[]
  interrupted?: boolean
  trace?: RunTrace
}
function historyTurn(m: Message) {
  const { role, text, member, actions, file, quote } = m
  return {
    role,
    text: [
      file && '当时文稿：' + file,
      member ? '发言者 ' + member.name : m.speaker,
      m.excerpt && '作者选段：' + m.excerpt,
      quote && '引用 ' + quote.name + ' 的话：' + quote.text,
      text,
      ...(actions ?? []).map(
        (a) => a.status + ' ' + a.path + (a.saved ? '' : '\n' + a.content.slice(0, 5000)),
      ),
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
async function digest(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

export function stillMatches(text: string, span?: Passage): span is Passage {
  return !!span?.text && span.from >= 0 && text.slice(span.from, span.from + span.text.length) === span.text
}
export type DocumentContext = {
  onSession?: (session: CoverSession) => void
  excerpt?: Passage & { documentId: string }
  consumeExcerpt?: () => void
  restored?: boolean
  root: string
  path: string | null
  view: EditorView | null
  disabled: boolean
  documentId: string
  applyEdit: (id: string, path: string | null, original: string, replace: () => void) => Promise<void>
  refreshFiles: () => void
  openFile: (relative: string) => void
}
type ChatProps = DocumentContext & {
  group?: Discussion
  modeKey?: string
  profiles?: Runtime[]
  skills?: Skill[]
  draft?: string
  rememberDraft?: (value: string) => void
  bot?: Bot
  model?: string
  agent: string
  agentName: string
  sessionKey: string
  hidden: boolean
  onBusy: (busy: boolean) => void
}

export function ChatPane(props: ChatProps) {
  const [input, changeInput] = useState(props.draft ?? '')
  function setInput(value: string) {
    changeInput(value)
    props.rememberDraft?.(value)
  }
  const [direct, changeDirect] = useState(() => {
    const saved = props.modeKey ? localStorage.getItem(props.modeKey) : null
    return saved == null ? !props.group : saved === 'true'
  })
  function setDirect(value: boolean) {
    changeDirect(value)
    try {
      if (props.modeKey) localStorage.setItem(props.modeKey, String(value))
    } catch {
      /* This room still retains the current mode. */
    }
  }
  const [whole, setWhole] = useState(
    () =>
      !!props.root &&
      (localStorage.getItem('book.whole.' + props.root) ?? String(!props.restored)) === 'true',
  )
  return (
    <SessionChat
      key={props.sessionKey}
      {...props}
      {...{ input, setInput, direct, setDirect, whole, setWhole }}
    />
  )
}

function SessionChat({
  excerpt,
  consumeExcerpt,
  input,
  setInput,
  direct,
  setDirect,
  root,
  path,
  agent,
  agentName,
  group,
  profiles = [],
  skills = [],
  bot,
  model,
  whole,
  setWhole,
  sessionKey,
  view,
  disabled,
  documentId,
  applyEdit,
  refreshFiles,
  openFile,
  onBusy,
  hidden,
}: ChatProps & {
  whole: boolean
  setWhole: (value: boolean) => void
  input: string
  setInput: (s: string) => void
  direct: boolean
  setDirect: (v: boolean) => void
}) {
  const key = sessionKey
  const file = path
    ? root && path.startsWith(root + '/')
      ? path.slice(root.length + 1)
      : basename(path)
    : view
      ? '未命名文稿'
      : ''
  const [replying, setReplying] = useState<Quoted>()
  const [talking, setTalking] = useState<{ member?: Participant; position: number; total: number }>()
  const [chat, setChat] = useState(() => readConversation(key))
  const stored = useRef<string | null>(null)
  const unsynced = useRef(false)
  const [pending, setPending] = useState(false)
  const [live, setLive] = useState('')
  const [activeTrace, setActiveTrace] = useState<RunTrace>()
  const [retryRequest, setRetryRequest] = useState('')
  const abortPending = useRef<((reason?: string) => void) | null>(null)
  const sentAt = useRef(-Infinity)
  const [committing, setCommitting] = useState(false)
  const stopRequested = useRef(false)
  const [error, setError] = useState('')
  const [storageError, setStorageError] = useState('')
  const job = useRef<string | null>(null)
  useEffect(() => {
    // Follow this conversation in other windows without touching the local input draft.
    function sync() {
      if (job.current || committing || unsynced.current) return
      try {
        const latest = localStorage.getItem(key)
        if (latest === stored.current) return
        stored.current = latest
        setChat(readConversation(key))
      } catch { /* Keep the in-memory conversation. */ }
    }
    sync()
    window.addEventListener('storage', sync)
    window.addEventListener('focus', sync)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('focus', sync)
    }
  }, [key, committing])
  const followReply = useRef(true)
  const feed = useRef<HTMLDivElement>(null)
  useEffect(
    () => () => {
      const id = job.current
      job.current = null
      abortPending.current?.()
      if (id) void invoke('cancel_agent', { id }).catch(() => {})
    },
    [],
  )
  useEffect(() => {
    if (!feed.current || hidden || !followReply.current) return
    feed.current.scrollTop = feed.current.scrollHeight
  }, [chat, live, activeTrace, pending, hidden])
  const field = useRef<HTMLTextAreaElement>(null)
  const [pinned, pin] = useState<typeof excerpt>()
  const passage = pinned?.documentId === documentId ? pinned : undefined
  useEffect(() => {
    if (excerpt && !pending && !committing && excerpt.documentId === documentId) {
      pin(excerpt)
      consumeExcerpt?.()
      field.current?.focus()
    }
  }, [excerpt, documentId, pending, committing, consumeExcerpt])
  useEffect(() => { pin(old => old?.documentId === documentId ? old : undefined) }, [documentId])
  const mention = useFileMentions(root, field, input, setInput, group?.members)
  useEffect(() => {
    if (hidden) mention.close()
  }, [hidden])
  useLayoutEffect(() => {
    if (!field.current || hidden) return
    field.current.style.height = 'auto'
    field.current.style.height = Math.min(field.current.scrollHeight, 152) + 'px'
  }, [input, hidden])
  const upcoming = group ? planTurn(group, input, replying) : null
  const starters: [IconName, string, string][] =
    group && group.members.length
      ? [
          ['discuss', '讨论一场戏', '请选出一场冲突最弱的戏，先说原因，再请另一位成员提出不同的改法。'],
          [
            'list',
            view ? '全员读稿' : '构思提纲',
            view
              ? '@所有人 请从各自角度审读，只补充其他人还没提过的问题，最后一位总结优先修改项。'
              : '@所有人 请一起构思剧本提纲，故事的起点是……',
          ],
        ]
      : bot
        ? [
            [
              'spark',
              '请 ' + bot.name + ' 评审',
              bot.starter || '请根据你的专业方向评审这份作品，指出最重要的问题和改进方案。',
            ],
            ['pen', '试改一场', '请挑一处关键场次，保留原意，给出改写示例并解释改动。'],
          ]
        : view
          ? [
              whole
                ? ['list', '梳理全书', '按章节梳理全书，列出关键转折和还未回收的伏笔。']
                : ['list', '梳理提纲', '帮我梳理这篇文稿的提纲，让每一节围绕一个清晰的问题展开。'],
              ['pen', '润色段落', '帮我润色选中的段落，保留原意，让表达更简洁自然。'],
            ]
          : [
              ['list', '构思提纲', '我想写一篇关于……的文稿，请帮我构思提纲。'],
              ['page', '起草新文稿', '请在本书创建一篇 Markdown 文稿，主题是……'],
            ]
  function update(messages: Message[]) {
    setChat({ messages })
    try {
      if (localStorage.getItem(key) !== stored.current) {
        unsynced.current = true
        setStorageError('其他窗口已更新这段对话。本窗口的新内容暂未保存，请复制需要保留的回复后新建对话。')
        return
      }
      const next = JSON.stringify({ messages })
      localStorage.setItem(key, next)
      stored.current = next
      unsynced.current = false
      setStorageError('')
    } catch {
      unsynced.current = true
      setStorageError('对话记录暂时只能保留在当前窗口。')
    }
  }
  // Native timeouts supervise the CLI. This also bounds skill discovery and IPC
  // before the child exists, including file reads stalled on a cloud volume.
  async function guarded<T>(task: Promise<T>, id: string, seconds: number, message: string) {
    let timer: number | undefined
    const cancel = new Promise<never>((_, reject) => {
      abortPending.current = (reason) => reject(Error(reason || '已停止生成'))
      timer = window.setTimeout(() => {
        if (job.current === id) void invoke('cancel_agent', { id }).catch(() => {})
        reject(Error(message))
      }, seconds * 1000)
    })
    try {
      return await Promise.race([task, cancel])
    } finally {
      window.clearTimeout(timer)
      abortPending.current = null
    }
  }
  async function send(continuation = false) {
    if (job.current || committing || (!continuation && !input.trim()) || disabled) return
    if (group && !group.members.length) {
      group.invite()
      return
    }
    const scoped = chat.messages.filter(
      (m) => !m.interrupted && (whole || !root || (m.file === file && !m.whole)),
    )
    const previousSpeaker = scoped.filter((m) => m.member).at(-1)?.member
    const request = continuation
      ? '请接着上面的讨论继续一轮，回应还没解决的分歧，给我一个新的可选方案。'
      : input.trim()
    const quote = continuation ? undefined : replying
    if (quote && !group?.members.some((b) => b.id === quote.id)) {
      setError('被回复的成员已离开本群，请取消引用或重新邀请。')
      return
    }
    const plan = group ? planTurn(group, request, quote, previousSpeaker?.id) : undefined
    const document = view ? view.state.doc.toString() : ''
    const selection = view ? view.state.selection.main : null
    const previous = scoped.filter((m) => m.applied && m.file === file).at(-1)?.applied
    if (passage && !stillMatches(document, passage)) {
      setError('原段落已变化，请重新划选或移除选段。')
      return
    }
    const target = passage ? { from: passage.from, text: passage.text } :
      selection && !selection.empty
        ? { from: selection.from, text: document.slice(selection.from, selection.to) }
        : stillMatches(document, previous)
          ? previous
          : undefined
    const next: Message[] = [...chat.messages, { role: 'user', text: request, file, whole, quote, excerpt: passage?.text }]
    const history = scoped.map(historyTurn)
    const said: Bot[] = []
    const skillCache = new Map<string, Skill>()
    followReply.current = true
    stopRequested.current = false
    sentAt.current = performance.now()
    onBusy(true)
    setPending(true)
    setRetryRequest('')
    setError('')
    mention.close()
    setReplying(undefined)
    pin(undefined)
    setInput('')
    setChat({ messages: next.slice() })
    let partial = ''
    let frame: number | undefined
    let id = ''
    let responding: Bot | undefined
    let speaker = ''
    let trace: RunTrace = { started: Date.now(), stage: '正在准备' }
    try {
      do {
        const current = plan ? plan.queue.shift() : bot
        responding = current
        const callId = crypto.randomUUID()
        id = callId
        job.current = callId
        partial = ''
        speaker = current?.name || agentName
        setLive('')
        setTalking({ member: current, position: said.length + 1, total: plan?.limit ?? 1 })
        const runtime = runtimeFor(current, profiles, { agent, agentName, model })
        speaker = [current?.name, runtime.agentName, runtime.model].filter(Boolean).join(' · ')
        trace = {
          started: Date.now(),
          stage: current?.skills?.length ? '正在载入技能' : '正在准备文稿',
          model: runtime.model,
        }
        setActiveTrace(trace)
        const bound = current?.skills?.length
          ? await guarded(
              assignedSkills(current, skills, skillCache),
              callId,
              20,
              '读取技能超时，请检查本机 Skills 或取消绑定后重试',
            )
          : []
        if (job.current !== callId) return
        if (stopRequested.current) throw Error('已停止生成')
        const assignment = [
          current?.intro && '分工 · ' + current.intro,
          bound.length && '技能 · ' + bound.map((s) => s.name).join('、'),
        ].filter(Boolean).join('　')
        trace = { ...trace, assignment, stage: '正在准备文稿' }
        setActiveTrace(trace)
        const note = group && current && plan ? groupDirections(group, current, plan, said, quote) : undefined
        const channel = new Channel<RunEvent | string>()
        let accepting = true
        const preparation = window.setTimeout(() => {
          if (job.current !== callId) return
          void invoke('cancel_agent', { id: callId }).catch(() => {})
          abortPending.current?.('准备文稿超时。请检查文件是否已下载到本机，或选「当前文稿」后用 @ 指定章节。')
        }, 30_000)
        channel.onmessage = (chunk) => {
          if (!accepting || job.current !== callId || stopRequested.current) return
          const event: RunEvent = typeof chunk === 'string' ? { kind: 'delta', text: chunk } : chunk
          if (event.kind !== 'stage' || !['正在检查运行器', '正在读取文稿'].includes(event.text))
            window.clearTimeout(preparation)
          if (event.kind === 'delta') partial += event.text
          trace = progress(trace, event)
          if (frame === undefined)
            frame = window.requestAnimationFrame(() => {
              frame = undefined
              if (job.current !== callId || stopRequested.current) return
              const preview = separateFocus(partial, true)
              setLive(preview.text)
              setActiveTrace({ ...trace, focus: preview.focus })
            })
        }
        const answer = await guarded(
          invoke<Answer>('run_agent', {
            id: callId,
            agent: runtime.agent,
            root: root || null,
            onDelta: channel,
            context: {
              direct: direct && !passage,
              revise_selection: !!passage,
              file,
              whole,
              mentions: root ? references(request) : [],
              bot: current ? directions(current, bound, note) : null,
              model: runtime.model || null,
              document,
              selection: target?.text ?? '',
              history: [...history],
              request,
            },
          }),
          callId,
          330,
          '运行器连接超时，请检查本机运行器后重试',
        ).finally(() => {
          accepting = false
          window.clearTimeout(preparation)
        })
        if (job.current !== callId) return
        if (stopRequested.current) throw Error('已停止生成')
        if (frame !== undefined) {
          window.cancelAnimationFrame(frame)
          frame = undefined
        }
        const { coverage } = answer
        const { text, focus } = separateFocus(answer.text)
        trace = { ...trace, focus, retry: undefined }
        const handoff =
          group && current ? splitHandoff(text, group, current) : { text, next: undefined, end: false }
        partial = handoff.text
        if (!partial.trim()) throw Error('没有返回有效发言')
        const response = direct && !passage ? parseReply(partial) : { text: partial, actions: [] }
        if (response.actions.length) {
          setCommitting(true)
          setActiveTrace({ ...trace, stage: group ? '正在整理改稿建议' : '正在处理文稿' })
          setLive(partial)
          for (const action of response.actions) {
            if (job.current !== callId) return
            try {
              if (action.kind === 'edit') {
                if (!action.content.trim()) throw Error('不能用空内容覆盖正文')
                if (action.path && action.path !== file) {
                  const hash = Object.hasOwn(coverage.complete, action.path)
                    ? coverage.complete[action.path]
                    : undefined
                  if (!hash) throw Error('没有读到完整原文，请用 @ 引用后重试')
                  action.digest = hash
                  action.status = '待确认修改'
                  continue
                }
                if (!view) throw Error('当前没有可修改的文稿')
                action.path = file
                if (group) {
                  action.digest = await digest(document)
                  action.status = '待确认修改'
                  continue
                }
                await replaceDocument(document, action.content)
                action.status = path ? '已修改并保存' : '已修改草稿'
              } else {
                if (!root) throw Error('请先打开书籍文件夹以创建新文稿')
                if (group) {
                  action.status = '待确认创建'
                  action.proposed = true
                  continue
                }
                await createDocument(action)
                action.status = '已创建'
              }
              action.saved = true
            } catch (e) {
              action.status = String(e)
            }
          }
          if (job.current !== callId) return
          setCommitting(false)
        }
        const prior = said.at(-1)
        let to: Bot | undefined
        if (group && current && plan) {
          said.push(current)
          const follow = nextSpeaker(plan, group, said, handoff)
          if (follow) plan.queue.push(follow)
          to = plan.queue[0]
        }
        const message: Message = {
          role: 'assistant',
          text: response.text,
          trace: completed(trace, '已完成'),
          target,
          actions: response.actions,
          file,
          whole,
          speaker,
          member: current ? { id: current.id, name: current.name } : undefined,
          skills: bound.map((s) => s.name),
          handoff: to?.name,
          respondingTo: prior?.name,
          evidence:
            root && (whole || references(request).length)
              ? {
                  full: Object.keys(coverage.complete).length + (view ? 1 : 0),
                  excerpts: coverage.excerpts,
                  skipped: coverage.skipped,
                }
              : undefined,
        }
        next.push(message)
        // Persist every complete speech so cancelling a later speaker cannot erase it.
        update(next.slice())
        const turn = historyTurn(message)
        history.push({ ...turn, text: '【本轮发言】' + turn.text })
        partial = ''
      } while (plan?.queue.length && !stopRequested.current)
    } catch (e) {
      if (job.current === id) {
        setError((responding ? responding.name + ' · ' : '') + (e instanceof Error ? e.message : String(e)))
        if (!said.length && !continuation) {
          setInput(request)
          setRetryRequest(request)
          setReplying(quote)
          pin(passage)
        }
        const unfinished = separateFocus(partial, true)
        if (unfinished.text)
          update([
            ...next,
            {
              role: 'assistant',
              text: streamingText(unfinished.text),
              trace: completed({ ...trace, focus: unfinished.focus }, stopRequested.current ? '已停止' : '已中断'),
              interrupted: true,
              file,
              whole,
              speaker,
              member: responding ? { id: responding.id, name: responding.name } : undefined,
            },
          ])
        else update(said.length ? next : chat.messages)
      }
    } finally {
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      if (job.current === id) {
        job.current = null
        onBusy(false)
        setPending(false)
        setTalking(undefined)
        setActiveTrace(undefined)
        setLive('')
        setCommitting(false)
      }
    }
  }
  async function createDocument(action: FileAction) {
    await invoke('create_agent_markdown', { root, relative: action.path, text: action.content })
    refreshFiles()
  }
  async function replaceDocument(original: string, content: string) {
    if (!view || !content.trim()) throw Error('不能用空内容覆盖正文')
    await applyEdit(documentId, path, original, () => {
      if (view.state.doc.toString() !== original) throw Error('正文已变化，请基于最新版本重新生成')
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
        annotations: [Transaction.userEvent.of('input'), isolateHistory.of('full')],
      })
    })
  }
  async function accept(action: FileAction) {
    if (pending || committing || disabled || action.saved) return
    const create = action.kind === 'create' && !!root && action.proposed
    if (!create && (!view || file !== action.path || !action.digest)) return
    const original = view?.state.doc.toString() ?? ''
    setCommitting(true)
    onBusy(true)
    setError('')
    try {
      if (create) await createDocument(action)
      else {
        if ((await digest(original)) !== action.digest) throw Error('原文已变化，请重新生成修改建议')
        await replaceDocument(original, action.content)
      }
      update(
        chat.messages.map((m) => ({
          ...m,
          actions: m.actions?.map((a) =>
            a === action
              ? { ...a, saved: true, status: create ? '已创建' : path ? '已修改并保存' : '已修改草稿' }
              : a,
          ),
        })),
      )
    } catch (e) {
      setError(String(e))
    } finally {
      setCommitting(false)
      onBusy(false)
    }
  }
  function apply(index: number, replace: boolean) {
    const message = chat.messages[index]
    if (!view || disabled || message.applied || pending || committing) return
    const target = message.target
    let from = view.state.selection.main.head,
      to = from
    if (replace) {
      if (
        (message.file != null && message.file !== file) ||
        !stillMatches(view.state.doc.toString(), target)
      ) {
        setError('原段落已变化，请重新选中正文并发送修改要求。')
        return
      }
      from = target.from
      to = from + target.text.length
    }
    view.dispatch({
      changes: { from, to, insert: message.text },
      selection: EditorSelection.cursor(from + message.text.length),
      scrollIntoView: true,
      annotations: Transaction.userEvent.of('input.paste'),
    })
    update(chat.messages.map((m, i) => (i === index ? { ...m, applied: { from, text: m.text }, file } : m)))
    setError('')
    view.focus()
  }
  return (
    <>
      {group && upcoming && (
        <div className="discussion-controls">
          <span className="runtime-control">
            <select
              aria-label="讨论方式"
              value={group.mode}
              disabled={pending || committing}
              onChange={(e) => group.setMode(e.target.value as Discussion['mode'])}
            >
              <option value="auto">自由讨论</option>
              <option value="round">全员轮流</option>
              <option value="solo">一人回答</option>
            </select>
            <Icon name="down" />
          </span>
          <small title="每次发言单独调用运行器。@ 点名优先，未点名时自由讨论最多发言三次。">
            {talking
              ? '发言中 · ' + talking.position + ' / ' + talking.total
              : upcoming.automatic
                ? '最多 3 次发言'
                : upcoming.limit === 1
                  ? upcoming.queue[0].name + ' 回答'
                  : upcoming.limit + ' 位发言'}
          </small>
        </div>
      )}
      <div
        className={'chat-feed' + (!chat.messages.length ? ' vacant' : '')}
        ref={feed}
        aria-live="polite"
        onScroll={(e) => {
          const node = e.currentTarget
          followReply.current = node.scrollHeight - node.scrollTop - node.clientHeight < 36
        }}
      >
        {!chat.messages.length && (
          <div className="chat-empty">
            {group ? (
              <div className="room-welcome">
                <div className="room-portrait">
                  <BotAvatar bot={{ id: 'group', name: group.title }} size={44} />
                </div>
                <h3>{group.members.length ? '从哪场戏聊起？' : '邀请你的创作搭档'}</h3>
                <p>
                  {group.members.length
                    ? '点头像私聊，或在群里 @ 成员和文稿。'
                    : '把 Bot 拉进群，一起推敲故事、人物和对白。'}
                </p>
                {!group.members.length && (
                  <button className="primary setup-assistant" onClick={group.invite}>
                    邀请成员
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="room-portrait">
                  <BotAvatar bot={bot ?? { name: '通用助手', id: 'general' }} size={46} />
                </div>
                <h3>{bot?.name || '一起写作'}</h3>
                <p>
                  {bot ? '这里的对话只保留在私聊，不会发到写作群。' : '起草、改稿，或选中一段正文交给我。'}
                </p>
              </>
            )}
            <div className="chat-starters">
              {(!group || group.members.length > 0) &&
                !input.trim() &&
                starters.map(([icon, label, prompt]) => (
                  <button
                    key={label}
                    disabled={disabled}
                    onClick={() => {
                      setInput(prompt)
                      field.current?.focus()
                    }}
                  >
                    <Icon name={icon} />
                    {label}
                    <Icon name="right" />
                  </button>
                ))}
            </div>
          </div>
        )}
        {chat.messages.map((m, i) => (
          <article className={'message ' + m.role} key={i}>
            {m.role === 'assistant' && (
              <div className="room-speaker" title={m.speaker}>
                {m.member ? (
                  <button
                    className="participant"
                    disabled={
                      !group || pending || committing || !group.members.some((b) => b.id === m.member?.id)
                    }
                    onClick={() => group?.privateChat(m.member!.id)}
                    title={group ? '与' + m.member.name + '私聊' : m.speaker}
                  >
                    <BotAvatar bot={m.member} size={25} />
                    <strong>{m.member.name}</strong>
                  </button>
                ) : (
                  <strong>{m.speaker || agentName}</strong>
                )}
                {m.respondingTo && <small>回应 {m.respondingTo}</small>}
                {group && m.member && !m.interrupted && group.members.some((b) => b.id === m.member?.id) && (
                  <button
                    className="reply-to"
                    aria-label={'回复 ' + m.member.name}
                    disabled={pending || committing}
                    onClick={() => {
                      setReplying({
                        ...m.member!,
                        text: (m.text || m.actions?.[0]?.path || '').slice(0, 500),
                      })
                      field.current?.focus()
                    }}
                  >
                    <Icon name="reply" />
                    回复
                  </button>
                )}
              </div>
            )}
            {m.trace && <RunProgress trace={m.trace} active={false} />}
            {m.excerpt && <details className="room-quote"><summary>引用选段 · {m.excerpt.length} 字符</summary>{m.excerpt}</details>}
            {m.quote && (
              <blockquote className="room-quote">
                {m.quote.name} · {m.quote.text}
              </blockquote>
            )}
            <div className="message-text">
              {m.role === 'assistant' ? <ReplyText text={m.text} /> : m.text}
            </div>
            {m.role === 'user' && root && (
              <small>
                {m.whole ? '全书' : '当前文稿'}
                {m.file ? ' · ' + m.file : ''}
              </small>
            )}
            {!!m.skills?.length && (
              <small className="used-skills">
                <Icon name="spark" />
                {m.skills.join(' · ')}
              </small>
            )}
            {m.evidence && (
              <details className="coverage">
                <summary>
                  全文 {m.evidence.full} 篇
                  {m.evidence.excerpts.length ? ' · 节选 ' + m.evidence.excerpts.length + ' 篇' : ''}
                  {m.evidence.skipped.length ? ' · 未读 ' + m.evidence.skipped.length + ' 篇' : ''}
                </summary>
                {!!m.evidence.excerpts.length && <div>仅节选：{m.evidence.excerpts.join('、')}</div>}
                {!!m.evidence.skipped.length && <div>未读：{m.evidence.skipped.join('、')}</div>}
                <div>用 @ 指定要完整引用的文稿。</div>
              </details>
            )}
            {m.interrupted && <small>未完成</small>}
            {m.actions?.map((a, n) => (
              <div className="file-result" key={n}>
                <strong>{a.status}</strong>{' '}
                {(a.saved && a.kind === 'create') || (a.digest && file !== a.path) ? (
                  <button onClick={() => openFile(a.path)}>{a.path} ↗</button>
                ) : (
                  a.path
                )}
                <details>
                  <summary>查看文稿内容</summary>
                  <pre>{a.content}</pre>
                  {a.proposed && !a.saved && (
                    <button disabled={pending || committing || disabled} onClick={() => void accept(a)}>
                      确认创建
                    </button>
                  )}
                  {a.digest &&
                    !a.saved &&
                    (file === a.path ? (
                      <button disabled={disabled || pending || committing} onClick={() => void accept(a)}>
                        采用并保存修改
                      </button>
                    ) : (
                      <button onClick={() => openFile(a.path)}>打开原文核对</button>
                    ))}
                </details>
              </div>
            ))}
            {m.role === 'assistant' && !m.interrupted && !m.actions?.length && view && (
              <div className="apply-actions">
                {m.applied ? (
                  <small>已采用</small>
                ) : (
                  <>
                    {m.target && (m.file == null || m.file === file) && (
                      <button disabled={disabled || pending || committing} onClick={() => apply(i, true)}>
                        替换原段落
                      </button>
                    )}
                    <button disabled={disabled || pending || committing} onClick={() => apply(i, false)}>
                      插入光标处
                    </button>
                  </>
                )}
              </div>
            )}
            {m.handoff && (
              <div className="handoff">
                <Icon name="arrow" />
                交给 {m.handoff}
              </div>
            )}
          </article>
        ))}
        {group &&
          !pending &&
          group.members.length > 0 &&
          chat.messages.length > 0 &&
          !input.trim() &&
          !passage && !replying && (
            <button
              className="continue-chat"
              disabled={disabled || committing}
              onClick={() => void send(true)}
            >
              <Icon name="discuss" />
              继续讨论
            </button>
          )}
        {pending && (
          <article className="message assistant">
            <div className="room-speaker">
              {talking?.member && <BotAvatar bot={talking.member} size={25} />}
              <strong>{talking?.member?.name || agentName}</strong>
              {talking && talking.total > 1 && (
                <small>
                  {talking.position} / {talking.total}
                </small>
              )}
            </div>
            {activeTrace && <RunProgress trace={activeTrace} active />}
            <div className="message-text">
              <ReplyText text={streamingText(live)} />
            </div>
          </article>
        )}
      </div>
      <div className="chat-compose">
        {error && (
          <p role="alert">
            {error}
            {!pending && retryRequest && retryRequest === input.trim() && (
              <button className="retry-send" disabled={disabled || committing} onClick={() => void send()}>
                重试
              </button>
            )}
          </p>
        )}
        {storageError && <p role="status">{storageError}</p>}
        <div className="compose-card">
          <div className="doc-context" title={path ?? root}>
            {root && (
              <span className="runtime-control scope-select">
                <select
                  aria-label="阅读范围"
                  title="整本书会将书内 Markdown 和 TXT 文稿提供给所选运行器，长文取节选"
                  disabled={pending}
                  value={whole ? 'book' : 'file'}
                  onChange={(e) => {
                    const value = e.target.value === 'book'
                    setWhole(value)
                    try {
                      localStorage.setItem('book.whole.' + root, String(value))
                    } catch {
                      setStorageError('本次阅读范围无法保存')
                    }
                  }}
                >
                  <option value="book">整本书</option>
                  <option value="file">当前文稿</option>
                </select>
                <Icon name="down" />
              </span>
            )}
            <Icon name={view ? 'page' : 'open'} />
            <span>{path ? basename(path) : view ? '未命名文稿' : basename(root) || '当前书籍'}</span>
            {(root || group) && (
              <button
                aria-label={group ? '提及成员或文稿' : '引用文件'}
                title={group ? '@ 成员或文稿' : '引用书内文稿 @'}
                disabled={pending || disabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={mention.trigger}
              >
                @
              </button>
            )}
          </div>
          {replying && (
            <div className="room-quote replying">
              <span>
                回复 {replying.name} · {replying.text}
              </span>
              <button aria-label="取消回复" onClick={() => setReplying(undefined)}>
                <Icon name="x" />
              </button>
            </div>
          )}
          {passage && <div className="room-quote pinned-passage">
            <span title={passage.text}><strong>修改选段</strong> · {passage.text}</span>
            <button aria-label="移除选段" onClick={() => { pin(undefined); setError(''); field.current?.focus() }}><Icon name="x"/></button>
          </div>}
          {mention.list}
          <textarea
            ref={field}
            rows={2}
            aria-label="给 AI 的写作要求"
            disabled={pending || disabled}
            value={input}
            placeholder={passage ? '希望怎样修改这段文字？' :
              group
                ? root
                  ? '发到群里，@ 成员或文稿…'
                  : '发到群里，@ 成员…'
                : bot
                  ? '私聊 ' + bot.name + '…'
                  : root
                    ? '输入要求，@ 引用文件…'
                    : '说说你想怎么写…'
            }
            aria-expanded={mention.opened}
            aria-controls={mention.opened ? 'book-mentions' : undefined}
            aria-activedescendant={mention.option}
            onBlur={mention.close}
            onClick={(e) => mention.inspect(input, e.currentTarget.selectionStart)}
            onChange={(e) => {
              setInput(e.target.value)
              mention.inspect(e.target.value, e.target.selectionStart)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || mention.keyboard(e)) return
              if (mention.opened && ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(e.key))
                mention.close()
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <div className="send-row">
            {passage ? <small className="passage-mode">预览回复后替换原段落</small> : <div className="chat-modes" role="group" aria-label="AI 工作模式">
              <button
                aria-pressed={direct}
                disabled={pending}
                onClick={() => setDirect(true)}
                title={group ? '每位成员都可以提出改稿，逐份确认后才写入' : '允许助手修改或创建文稿'}
              >
                <Icon name="pen" />
                {group ? '提议改稿' : '直接编辑'}
              </button>
              <button
                aria-pressed={!direct}
                disabled={pending}
                onClick={() => setDirect(false)}
                title="讨论后手动采用回复"
              >
                <Icon name="discuss" />
                仅对话
              </button>
            </div>}
            {pending ? (
              <button
                key="stop"
                className="send-control stop"
                aria-label="停止"
                title="停止生成"
                disabled={committing}
                onClick={(event) => {
                  // A second click at Send's coordinates can land on the new Stop control.
                  if (event.detail > 1 || (event.detail === 1 && performance.now() - sentAt.current < 400)) return
                  stopRequested.current = true
                  abortPending.current?.()
                  void invoke('cancel_agent', { id: job.current }).catch((e) => setError(String(e)))
                }}
              >
                <Icon name="stop" />
              </button>
            ) : (
              <button
                key="send"
                className="send-control"
                aria-label="发送"
                disabled={disabled || committing || !input.trim() || (group && !group.members.length)}
                onClick={() => void send()}
                title="发送（⌘↵）"
              >
                <Icon name="send" />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
