import { ModelPicker } from './ModelPicker'
import { BotManager, useWritingBots, type Bots, type Bot } from './WritingBots'
import { BotAvatar } from './BotAvatar'
import type { DiscussionMode } from './discussion'
import './rooms.css'
import './assistant.css'
import { Icon, type IconName } from './Icon'
import { ReplyText } from './ReplyText'
import { ChatDialog } from './ChatDialog'
import { useEffect, useRef, useState } from 'react'
import { ChatPane, readConversation, type DocumentContext } from './ChatPane'
import { RuntimeManager, providers, type RuntimeStore, type Runtime } from './Runtimes'

type Session = { key: string; runtime: string; name: string; started: number; executable?: string | null }
type Sessions = { active: string | null; items: Session[] }

function loadSessions(scope: string, root: string, path: string | null): Sessions {
  const raw = localStorage.getItem(scope)
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (
        Array.isArray(parsed.items) &&
        parsed.items.every((s: Session) => s && typeof s.key === 'string' && typeof s.runtime === 'string')
      )
        return parsed
    } catch {}
  }
  const items: Session[] = []
  if (scope.startsWith('book.room.')) return { items, active: null }
  for (const [runtime, name] of Object.entries(providers)) {
    const key = 'book.chat.' + JSON.stringify([root, path, runtime])
    if (readConversation(key).messages.length) items.push({ key, runtime, name, started: 0 })
  }
  return { items, active: items.find((s) => s.runtime === localStorage.getItem('book.runtime'))?.key ?? null }
}

type PanelProps = DocumentContext & { runtimes: RuntimeStore; hidden: boolean }
const general: Bot = {
  id: 'general',
  name: '通用助手',
  intro: '通用写作与旧版会话',
  prompt: '协助作者写作',
  starter: '',
}

export function ChatPanel(props: PanelProps) {
  const project = JSON.stringify([props.root, props.root ? null : props.path ?? props.documentId])
  const position = 'book.room-active.' + project
  const nameKey = 'book.room-name.' + project
  const bots = useWritingBots(props.root)
  const [roomId, setRoomId] = useState(() => localStorage.getItem(position) ?? 'group')
  const [groupName, setGroupName] = useState(() => localStorage.getItem(nameKey) ?? '写作群')
  const [show, setShow] = useState<'directory' | 'manager' | null>(null)
  const [editId, edit] = useState<string>()
  const [activeMembers, setActiveMembers] = useState<Set<string> | null>(null)
  const [error, setError] = useState('')
  const drafts = useRef(new Map<string, string>())
  const contact = roomId === 'general' ? general : bots.all.find((b) => b.id === roomId)
  const group = !contact
  const room = contact?.id ?? 'group'
  function move(id: string) {
    setShow(null)
    setRoomId(id)
    try {
      localStorage.setItem(position, id)
    } catch {
      setError('无法记住当前会话')
    }
  }
  function rename(title: string) {
    setGroupName(title)
    try {
      localStorage.setItem(nameKey, title)
    } catch {
      setError('无法保存群名')
    }
  }
  function manage(id?: string) {
    edit(id)
    setShow('manager')
  }
  const oldScope = props.root
    ? 'book.project-sessions.' + JSON.stringify(props.root)
    : 'book.sessions.' + project
  return (
    <section id="writing-assistant" className="chat-pane" hidden={props.hidden} aria-label="AI 对话">
      {error && <small role="alert">{error}</small>}
      <Room
        key={room}
        {...props}
        scope={room === 'general' ? oldScope : 'book.room.' + JSON.stringify([project, room])}
        contact={contact}
        groupName={groupName}
        activeMembers={activeMembers}
        setBusy={(value) => setActiveMembers(value ? new Set(bots.enabled.map((b) => b.id)) : null)}
        bots={bots}
        manage={manage}
        move={move}
        directory={() => setShow('directory')}
        draft={drafts.current.get(room) ?? ''}
        rememberDraft={(value) => drafts.current.set(room, value)}
      />
      {show === 'manager' && (
        <BotManager
          bots={bots}
          runtimes={props.runtimes}
          initialBotId={editId}
          busy={!!activeMembers}
          privateInvite={!group}
          groupName={groupName}
          close={() => setShow(null)}
        />
      )}
      {show === 'directory' && (
        <Directory
          groupName={groupName}
          rename={rename}
          room={group ? 'group' : room}
          bots={bots}
          move={move}
          manage={manage}
          close={() => setShow(null)}
        />
      )}
    </section>
  )
}
type Navigation = { groupName: string; bots: Bots; manage: (id?: string) => void; move: (id: string) => void }
function Directory({
  groupName,
  bots,
  move,
  manage,
  close,
  room,
  rename,
}: Navigation & { close: () => void; room: string; rename: (v: string) => void }) {
  const [name, setName] = useState<string | null>(null)
  return (
    <ChatDialog title="群聊与私聊" close={close}>
      <div className="room-directory">
        {name === null ? (
          <div className="room-row">
            <button aria-current={room === 'group' ? 'page' : undefined} onClick={() => move('group')}>
              <BotAvatar bot={{ id: 'group', name: groupName }} size={36} />
              <span>
                <b>{groupName}</b>
                <small>{bots.enabled.length} 位 Bot · 共享本群对话</small>
              </span>
            </button>
            <button aria-label="修改群名" title="修改群名" onClick={() => setName(groupName)}>
              <Icon name="pen" />
            </button>
          </div>
        ) : (
          <form
            className="manual-model"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) {
                rename(name.trim())
                setName(null)
              }
            }}
          >
            <input
              autoFocus
              maxLength={30}
              aria-label="群名"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="primary" disabled={!name.trim()}>
              保存
            </button>
          </form>
        )}
        <button className="room-invite-link" onClick={() => manage()}>
          <Icon name="new" />
          邀请与管理成员
        </button>
        <h3>私聊</h3>
        {[...bots.all, general].map((bot) => (
          <div className="room-row" key={bot.id}>
            <button
              aria-label={'打开私聊 ' + bot.name}
              aria-current={room === bot.id ? 'page' : undefined}
              onClick={() => move(bot.id)}
            >
              <BotAvatar bot={bot} size={34} />
              <span>
                <b>{bot.name}</b>
                <small>{bot.intro || '自建 Bot'}</small>
              </span>
            </button>
            {bot.id !== 'general' && (
              <button
                aria-label={'配置 ' + bot.name}
                title="配置 Bot 和 Skills"
                onClick={() => manage(bot.id)}
              >
                <Icon name="settings" />
              </button>
            )}
          </div>
        ))}
      </div>
    </ChatDialog>
  )
}

function Room({
  runtimes,
  hidden,
  scope,
  contact,
  bots,
  groupName,
  manage,
  move,
  directory,
  draft,
  rememberDraft,
  activeMembers,
  setBusy,
  ...doc
}: PanelProps &
  Navigation & {
    scope: string
    contact?: Bot
    directory: () => void
    draft: string
    rememberDraft: (value: string) => void
    activeMembers: Set<string> | null
    setBusy: (busy: boolean) => void
  }) {
  const modeKey = scope + '.mode'
  const [mode, changeMode] = useState<DiscussionMode>(() => {
    const m = localStorage.getItem(modeKey)
    return m === 'round' || m === 'solo' ? m : 'auto'
  })
  const group = !contact
  const personal = contact && contact.id !== 'general' ? contact : undefined
  const [models, setModels] = useState<Record<string, string>>({})
  const [sessions, setSessions] = useState(() => loadSessions(scope, doc.root, doc.root ? null : doc.path))
  const [dialog, setDialog] = useState<'history' | 'settings' | null>(null)
  const busy = !!activeMembers
  const roster = useRef<HTMLElement>(null)
  const previousSize = useRef(bots.enabled.length)
  useEffect(() => {
    if (roster.current && previousSize.current < bots.enabled.length)
      roster.current.scrollLeft = roster.current.scrollWidth
    previousSize.current = bots.enabled.length
  }, [bots.enabled.length])
  const [error, setError] = useState('')
  const enabled = runtimes.rows.filter((r) => r.enabled && r.executable)
  const selected = sessions.items.find((s) => s.key === sessions.active)
  const profile = enabled.find(
    (r) => r.id === selected?.runtime && (!selected.executable || selected.executable === r.executable),
  )
  const defaultModelKey = 'book.model.' + JSON.stringify([doc.root, profile?.id, profile?.executable])
  const modelKey = contact && contact.id !== 'general' ? scope + '.' + defaultModelKey : defaultModelKey
  const model = profile?.kind === 'dsh' ? '' : models[modelKey] ?? localStorage.getItem(modelKey) ?? ''
  useEffect(() => {
    if (selected && profile) doc.onSession?.({
      root: doc.root, key: selected.key, name: contact?.name ?? groupName,
      runtime: personal?.runtime || profile.id, model: personal?.model || model,
    })
  }, [selected, profile, contact?.name, groupName, personal?.runtime, personal?.model, model, doc.root, doc.onSession])
  function chooseModel(value: string) {
    setModels((prev) => ({ ...prev, [modelKey]: value }))
    try {
      localStorage.setItem(modelKey, value)
    } catch {
      setError('模型选择只在本次使用中生效')
    }
  }
  const fallback =
    enabled.find((r) => r.id === localStorage.getItem('book.runtime')) ??
    enabled.find((r) => r.id === 'codex') ??
    enabled[0]
  function remember(next: Sessions) {
    setSessions(next)
    try {
      // Another window may have added sessions while this one was editing.
      const known = new Set([...sessions.items, ...next.items].map(item => item.key))
      const extra = loadSessions(scope, doc.root, doc.root ? null : doc.path).items.filter(item => !known.has(item.key))
      const merged = extra.length ? { ...next, items: [...extra, ...next.items] } : next
      if (extra.length) setSessions(merged)
      localStorage.setItem(scope, JSON.stringify(merged))
      setError('')
    } catch {
      setError('会话索引只能保留在当前窗口')
    }
  }
  function start(r: Runtime, clearCurrent = false) {
    const session = {
      key: 'book.session.' + crypto.randomUUID(),
      runtime: r.id,
      name: r.name,
      started: Date.now(),
      executable: r.executable,
    }
    const previous = sessions.items.filter(
      (s) => s.key !== sessions.active || (!clearCurrent && readConversation(s.key).messages.length > 0),
    )
    if (clearCurrent && selected) localStorage.removeItem(selected.key)
    remember({ items: [...previous, session], active: session.key })
  }
  useEffect(() => {
    if (runtimes.busy || runtimes.error || profile) return
    setBusy(false)
    if (fallback) start(fallback)
  }, [runtimes.busy, runtimes.error, profile, fallback])
  const archive =
    dialog !== 'history'
      ? []
      : sessions.items
          .filter((s) => (!profile || s.key !== sessions.active) && readConversation(s.key).messages.length)
          .reverse()
  // Read old per-document indexes only when history is requested.
  if (dialog === 'history' && doc.root && contact?.id === 'general') {
    const seen = new Set([...sessions.items.map((s) => s.key)])
    const prefix = 'book.sessions.[' + JSON.stringify(doc.root) + ','
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!
      if (!key.startsWith(prefix) && !key.startsWith(prefix.replace('sessions', 'chat'))) continue
      try {
        const [, path, legacyRuntime] = JSON.parse(key.slice(key.indexOf('[')))
        const old: Session[] = legacyRuntime
          ? [{ key, runtime: legacyRuntime, name: legacyRuntime, started: 0 }]
          : loadSessions(key, doc.root, path).items
        for (const s of old)
          if (!seen.has(s.key) && readConversation(s.key).messages.length) {
            archive.push({ ...s, name: s.name + ' · ' + (path?.split('/').pop() || '旧版') })
            seen.add(s.key)
          }
      } catch {
        /* Ignore an invalid legacy index. */
      }
    }
  }
  return (
    <>
      <header className="chat-header room-header" data-tauri-drag-region>
        {!group && <Tool name="back" label="返回写作群" disabled={busy} onClick={() => move('group')} />}
        <button
          className="room-title"
          aria-label="群聊与私聊"
          title="切换群聊、私聊或修改群名"
          disabled={busy}
          onClick={directory}
        >
          <strong>{contact?.name ?? groupName}</strong>
          <Icon name="down" />
        </button>
        <div className="chat-tools">
          <Tool
            name="new"
            label="新建对话"
            disabled={busy || !profile}
            onClick={() => profile && start(profile)}
          />
          <Tool name="history" label="历史会话" onClick={() => setDialog('history')} />
          <Tool name="gear" label="全局运行器设置" disabled={busy} onClick={() => setDialog('settings')} />
        </div>
      </header>
      {group ? (
        <nav ref={roster} className="member-strip" aria-label="群成员">
          <button
            title={busy ? '邀请新成员，下一轮参与讨论' : '邀请、移出成员或配置 Skills'}
            aria-label="邀请与管理成员"
            className="invite-member"
            onClick={() => manage()}
          >
            <span>
              <Icon name="new" />
            </span>
            <small>邀请</small>
          </button>
          {bots.enabled.map((b) => (
            <button
              key={b.id}
              title={
                activeMembers && !activeMembers.has(b.id)
                  ? b.name + ' · 下一轮参与'
                  : '与' + b.name + '私聊 · ' + b.intro
              }
              aria-label={'私聊 ' + b.name}
              className={activeMembers && !activeMembers.has(b.id) ? 'next-member' : undefined}
              disabled={busy}
              onClick={() => move(b.id)}
            >
              <BotAvatar bot={b} size={32} />
              <small>{b.name}</small>
            </button>
          ))}
        </nav>
      ) : (
        <div className="private-contact">
          <BotAvatar bot={contact} size={32} />
          <div>
            <strong>私聊</strong>
            <small>{contact.intro || '仅在此会话中交流'}</small>
          </div>
          <button
            aria-label="邀请到写作群"
            title={'邀请 Bot 加入「' + groupName + '」，不会共享私聊内容'}
            className="invite-from-private"
            onClick={() => manage()}
          >
            <Icon name="new" />
            邀请入群
          </button>
          {personal && (
            <button disabled={busy} aria-label="配置当前 Bot" onClick={() => manage(personal.id)}>
              <Icon name="settings" />
              Skills
            </button>
          )}
        </div>
      )}
      {profile &&
        (personal?.runtime ? (
          <button disabled={busy} className="bound-model" onClick={() => manage(personal.id)}>
            <span>
              {enabled.find((p) => p.id === personal.runtime)?.name ?? '运行器不可用'} ·{' '}
              {personal.model || '默认模型'}
            </span>
            <Icon name="down" />
          </button>
        ) : (
          <div className="conversation-runtime">
            <span className="runtime-control">
              <select
                aria-label="对话运行器"
                title="切换运行器会开启新会话"
                value={profile.id}
                disabled={busy || runtimes.busy}
                onChange={(event) => {
                  const next = enabled.find((r) => r.id === event.currentTarget.value)
                  if (next && next.id !== profile.id && !busy && !runtimes.busy) start(next)
                }}
              >
                {enabled.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </span>
            <ModelPicker
              key={modelKey}
              runtime={profile}
              model={model}
              onSelect={chooseModel}
              busy={busy || runtimes.busy}
            />
          </div>
        ))}
      {error && <p role="alert">{error}</p>}
      {profile && selected ? (
        <ChatPane
          {...doc}
          hidden={hidden}
          agent={profile.id}
          agentName={profile.name}
          bot={personal}
          profiles={enabled}
          skills={bots.skills}
          modeKey={scope + '.direct'}
          draft={draft}
          rememberDraft={rememberDraft}
          group={
            group
              ? {
                  title: groupName,
                  members: bots.enabled,
                  mode,
                  setMode: (m) => {
                    changeMode(m)
                    try {
                      localStorage.setItem(modeKey, m)
                    } catch {
                      setError('无法保存讨论方式')
                    }
                  },
                  invite: () => manage(),
                  privateChat: move,
                }
              : undefined
          }
          model={model}
          sessionKey={selected.key}
          onBusy={setBusy}
        />
      ) : (
        <div className="chat-feed vacant">
          <div className="chat-empty">
            <span className="empty-mark">
              <Icon name="pen" />
            </span>
            <h3>{runtimes.busy ? '正在检索本机运行器…' : '连接本地写作助手'}</h3>
            {!runtimes.busy && (
              <>
                <p>{runtimes.error || '打开设置自动查找本机工具，开启其中一个就能开始对话。'}</p>
                <button className="setup-assistant" onClick={() => setDialog('settings')}>
                  打开设置
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {dialog && (
        <ChatDialog
          title={dialog === 'history' ? (contact?.name ?? groupName) + ' · 历史会话' : '全局运行器设置'}
          close={() => setDialog(null)}
        >
          {dialog === 'settings' ? (
            <RuntimeManager store={runtimes} />
          ) : (
            <div className="session-history">
              {archive.length ? (
                archive.map((s) => (
                  <History
                    key={s.key}
                    session={s}
                    resume={
                      !busy &&
                      enabled.some(
                        (r) => r.id === s.runtime && (!s.executable || r.executable === s.executable),
                      ) &&
                      sessions.items.includes(s)
                        ? () => {
                            remember({ ...sessions, active: s.key })
                            setDialog(null)
                          }
                        : undefined
                    }
                  />
                ))
              ) : (
                <p>还没有历史会话。新建对话后，可以在这里查看之前的内容。</p>
              )}
              {contact?.id !== 'general' && (
                <button className="room-invite-link" disabled={busy} onClick={() => move('general')}>
                  查看通用助手与旧版会话
                </button>
              )}
              {profile && selected && readConversation(selected.key).messages.length > 0 && (
                <button
                  className="reset-chat"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('清空当前会话的对话记录？')) {
                      start(profile, true)
                      setDialog(null)
                    }
                  }}
                >
                  清空当前会话…
                </button>
              )}
            </div>
          )}
        </ChatDialog>
      )}
    </>
  )
}

function Tool({
  name,
  label,
  disabled,
  onClick,
}: {
  name: IconName
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button className="chat-tool" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon name={name} />
    </button>
  )
}

function History({ session, resume }: { session: Session; resume?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {session.name} · {session.started ? new Date(session.started).toLocaleString() : '旧版会话'}
      </summary>
      {open && (
        <div>
          {resume && (
            <button className="room-invite-link" onClick={resume}>
              继续这段对话
            </button>
          )}
          {readConversation(session.key).messages.map((m, i) => (
            <div key={i} className="message">
              <strong>{m.role === 'user' ? '你' : m.speaker || session.name}</strong>
              {m.file && <small> · {m.file}</small>}
              <div className="message-text">
                {m.role === 'assistant' ? <ReplyText text={m.text} /> : m.text}
              </div>
              {m.actions?.map((a, n) => (
                <details key={n}>
                  <summary>
                    {a.status} {a.path}
                  </summary>
                  <pre>{a.content}</pre>
                </details>
              ))}
            </div>
          ))}
        </div>
      )}
    </details>
  )
}
