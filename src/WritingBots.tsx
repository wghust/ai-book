import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { BotAvatar } from './BotAvatar'
import { ModelPicker } from './ModelPicker'
import type { RuntimeStore } from './Runtimes'
import './bot-settings.css'
import { Icon } from './Icon'
import { basename } from './useDocuments'
import { ChatDialog } from './ChatDialog'

export type Bot = {
  id: string
  name: string
  prompt: string
  intro: string
  starter: string
  runtime?: string
  model?: string
  skills?: string[]
}
const builtins: Bot[] = [
  {
    id: 'story',
    name: '剧本医生',
    intro: '梳理戏剧结构、冲突与节奏',
    prompt:
      '你是剧本医生。从人物目标、阻力、选择、代价和转折梳理故事。先指出最影响观众理解的一处问题，引用具体章节和场次，设计尽量少改动的修复方案。保留作者的基调和有意的悬念。',
    starter: '诊断剧本结构，找出最需要加强的冲突，给出两种改法。',
  },
  {
    id: 'character',
    name: '人物顾问',
    intro: '追踪动机、关系和人物弧光',
    prompt:
      '你是编剧室的人物顾问。对照各场角色知道什么、想得到什么、为何在此刻行动。通过行动和细节表现弧光，发现动机断裂时给出铺垫或回收的可拍方案，不擅自补造设定。',
    starter: '梳理主角的动机变化，指出缺少铺垫的关键选择。',
  },
  {
    id: 'voice',
    name: '对白教练',
    intro: '打磨口吻、节拍与潜台词',
    prompt:
      '你是对白教练。辨认不同角色的用词、语速、关系距离和言外之意。找出说明性台词，用短句、打断、停顿或动作替代。给出可直接试读的台词，对比改动带来的戏剧效果。',
    starter: '挑出最像在交代剧情的三句对白，改成有潜台词的版本。',
  },
  {
    id: 'continuity',
    name: '连续性审校',
    intro: '核对时间线、线索和前后设定',
    prompt:
      '你负责剧本连续性。按场次核对人物在场情况、已知信息、道具去向、时空和伏笔回收。列出矛盾双方出处、风险和最小修正，明确区分已证实的矛盾和材料不足的疑点。',
    starter: '跨章节检查时间线和人物信息，列出互相矛盾的场次与修复建议。',
  },
]
export type Skill = { id: string; name: string; prompt: string }
type Installed = { id: string; name: string; description: string }
const presets: Skill[] = [
  {
    id: 'beats',
    name: '节拍拆解',
    prompt: '按场次列出人物目标、阻碍、行动、转折和场尾悬念。定位重复节拍，给出一处可执行的删减或调序方案。',
  },
  {
    id: 'subtext',
    name: '潜台词分析',
    prompt: '对每处核心对白，分别说明字面意思、真实诉求、角色不能说破的原因，给出一次用行动替换解释的演示。',
  },
  {
    id: 'payoff',
    name: '伏笔追踪',
    prompt:
      '逐一配对线索的首次出现、再次强化与回收位置。注明文稿名和场次，标记缺口，材料不全时列出需要补充的文稿。',
  },
]
type Library = { bots: Bot[]; skills: Skill[] }
const libraryKey = 'book.writing-library.v2'
function saved<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
function loadLibrary(): Library {
  const data = saved<Library>(libraryKey, { bots: saved<Bot[]>('book.writing-bots', []), skills: [] })
  return {
    bots: Array.isArray(data.bots)
      ? data.bots.filter(
          (b) => b && typeof b.id === 'string' && typeof b.name === 'string' && typeof b.prompt === 'string',
        )
      : [],
    skills: Array.isArray(data.skills)
      ? data.skills.filter(
          (s) => s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.prompt === 'string',
        )
      : [],
  }
}
function members(key: string) {
  const list = saved<{ enabled?: string[] }>(key, {}).enabled
  return Array.isArray(list) ? Array.from(new Set(list)) : builtins.map((b) => b.id)
}
function builtin(id: string) {
  return builtins.find((b) => b.id === id)
}
export function useWritingBots(root: string) {
  const key = 'book.project-bots.' + JSON.stringify(root)
  const [library, setLibrary] = useState(loadLibrary)
  const [project, setProject] = useState(() => ({ key, ids: members(key) }))
  const [error, setError] = useState('')
  const ids = project.key === key ? project.ids : members(key)
  const all = useMemo(
    () => [
      ...builtins.map((b) => library.bots.find((c) => c.id === b.id) ?? b),
      ...library.bots.filter((b) => !builtin(b.id)),
    ],
    [library],
  )
  const enabled = useMemo(() => ids.flatMap((id) => all.filter((b) => b.id === id)), [all, ids])
  const skills = useMemo(() => [...presets, ...library.skills], [library])
  function save(next: string[], updated?: Library) {
    try {
      const previous = localStorage.getItem(key)
      localStorage.setItem(key, JSON.stringify({ enabled: next }))
      if (updated) {
        try {
          localStorage.setItem(libraryKey, JSON.stringify(updated))
        } catch (e) {
          if (previous === null) localStorage.removeItem(key)
          else localStorage.setItem(key, previous)
          throw e
        }
        setLibrary(updated)
      }
      setProject({ key, ids: next })
      setError('')
      return true
    } catch {
      setError('未保存，请检查本机存储空间后重试。')
      return false
    }
  }
  function toggle(id: string, on: boolean) {
    if (!all.some((b) => b.id === id) || ids.includes(id) === on) return
    save(on ? [...ids, id] : ids.filter((i) => i !== id))
  }
  function store(bot: Bot, skillList = skills) {
    const id = bot.id || crypto.randomUUID()
    const next = [...library.bots.filter((b) => b.id !== id), { ...bot, id }]
    const deleted = library.skills.filter((s) => !skillList.some((a) => a.id === s.id))
    const updated = {
      bots: deleted.length
        ? next.map((b) => ({ ...b, skills: b.skills?.filter((k) => !deleted.some((s) => s.id === k)) }))
        : next,
      skills: skillList.filter((s) => !presets.some((p) => p.id === s.id) && !s.id.startsWith('local:')),
    }
    return save(bot.id ? ids : [...ids, id], updated)
  }
  function remove(id: string) {
    if (builtin(id)) return
    return save(
      ids.filter((i) => i !== id),
      { ...library, bots: library.bots.filter((b) => b.id !== id) },
    )
  }
  return { root, all, enabled, skills, toggle, store, remove, error }
}
export type Bots = ReturnType<typeof useWritingBots>
type ManagerProps = {
  bots: Bots
  runtimes: RuntimeStore
  close: () => void
  initialBotId?: string
  busy?: boolean
  privateInvite?: boolean
  groupName?: string
}
const blank: Bot = { id: '', name: '', intro: '', starter: '', prompt: '' }
export function BotManager({
  bots,
  runtimes,
  close,
  initialBotId,
  busy = false,
  privateInvite = false,
  groupName = '写作群',
}: ManagerProps) {
  const [editing, edit] = useState(() => bots.all.find((b) => b.id === initialBotId))
  const [query, search] = useState('')
  const [tab, showSkills] = useState(false)
  const q = query.toLocaleLowerCase().trim()
  const matches = (b: Bot) => [b.name, b.intro].some((s) => s.toLocaleLowerCase().includes(q))
  function open(b: Bot | undefined, skills = false) {
    showSkills(skills)
    edit(b)
  }
  const available = bots.all.filter((b) => !bots.enabled.includes(b))
  function row(b: Bot, joined: boolean) {
    const runtime = runtimes.rows.find((r) => r.id === b.runtime)
    const label = joined ? '移出' : '加入'
    return (
      <div className="cast-row" key={b.id}>
        <button disabled={busy} aria-label={'编辑 ' + b.name} className="cast-person" onClick={() => open(b)}>
          <BotAvatar bot={b} size={36} />
          <span>
            <strong>{b.name}</strong>
            <small>{b.intro || b.prompt}</small>
          </span>
        </button>
        <button
          className="cast-config"
          disabled={busy}
          aria-label={'配置 ' + b.name + ' 的 Skills'}
          onClick={() => open(b, true)}
        >
          <span>{b.runtime ? runtime?.name || '运行器不可用' : '跟随会话'}</span>
          <small>{b.skills?.length ?? 0} Skills</small>
        </button>
        <button
          className="cast-icon"
          title="复制 Bot"
          aria-label={'复制 ' + b.name}
          onClick={() => open({ ...b, id: '', name: b.name.slice(0, 25) + ' 副本' })}
        >
          <Icon name="newPage" />
        </button>
        <button
          className={joined ? '' : 'primary'}
          aria-label={label + ' ' + b.name}
          disabled={busy && joined}
          onClick={() => bots.toggle(b.id, !joined)}
        >
          {label}
        </button>
      </div>
    )
  }
  const title = editing ? (editing.id ? '编辑 Bot' : '新建 Bot') : '群成员与 Bot 库'
  return (
    <ChatDialog key={editing?.id ?? 'library'} title={title} close={close}>
      <div className="cast-settings">
        {editing ? (
          <BotEditor
            bot={editing}
            bots={bots}
            runtimes={runtimes}
            onDone={() => {
              open(undefined)
              search('')
            }}
            initialSkills={tab}
            busy={busy}
          />
        ) : (
          <>
            <div className="cast-toolbar">
              <input
                type="search"
                aria-label="搜索 Bot"
                placeholder="搜索名称或专长"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <button className="primary" onClick={() => open(blank)}>
                ＋ 新建 Bot
              </button>
            </div>
            {(busy || privateInvite) && (
              <div className="cast-live" role="status">
                {privateInvite
                  ? '邀请成员加入「' + groupName + '」。本次私聊保持独立，不会转发到群里。'
                  : '本轮讨论继续进行，新成员从下一轮开始参与。'}
                {busy && ' 发言结束后可移出成员或修改已有设定。'}
              </div>
            )}
            <div className="cast-section">
              <h3>
                {bots.root ? basename(bots.root) : '独立文稿'} · 群成员 ({bots.enabled.length})
              </h3>
              {bots.enabled.filter(matches).map((b) => row(b, true))}
              {!bots.enabled.some(matches) && (
                <p>{q ? '没有匹配的群成员' : '从下方邀请 Bot，或新建一个角色加入本群。'}</p>
              )}
              <h3>可邀请的 Bot ({available.length})</h3>
              {available.filter(matches).map((b) => row(b, false))}
              {!available.some(matches) && <p>{q ? '没有匹配的 Bot' : '所有 Bot 都在群里了。'}</p>}
            </div>
            <div className="cast-footer">
              <small>{busy ? '可继续邀请或新建 Bot。' : '点击名字编辑设定。移出后仍保留在 Bot 库中。'}</small>
              <button onClick={close}>完成</button>
            </div>
          </>
        )}
        {bots.error && <p role="alert">{bots.error}</p>}
      </div>
    </ChatDialog>
  )
}

function BotEditor({
  bot,
  bots,
  runtimes,
  onDone,
  initialSkills,
  busy,
}: {
  bot: Bot
  bots: Bots
  runtimes: RuntimeStore
  onDone: () => void
  initialSkills: boolean
  busy: boolean
}) {
  const [draft, setDraft] = useState(bot)
  const [skills, setSkills] = useState(bots.skills)
  const [tab, showSkills] = useState(initialSkills)
  const [editing, editSkill] = useState<Skill>()
  const name = draft.name.trim()
  const conflict =
    /^(?:所有人|everyone|通用助手)$/i.test(name) || /^[@＠「]/.test(name)
      ? '请避开群聊关键字和 @、＠、「 开头的名称'
      : bots.all.some((b) => b.id !== bot.id && b.name.toLocaleLowerCase() === name.toLocaleLowerCase())
        ? '此名称已被使用'
        : ''
  const selected = draft.skills ?? []
  const enabled = runtimes.rows.filter((r) => r.enabled && r.executable)
  const runtime = enabled.find((r) => r.id === draft.runtime)
  const original = builtin(bot.id)
  function save() {
    if (
      bots.store(
        {
          ...draft,
          name,
          prompt: draft.prompt.trim(),
          intro: draft.intro.trim(),
          starter: draft.starter.trim(),
        },
        skills,
      )
    )
      onDone()
  }
  function removeSkill(id: string) {
    const used = bots.all.filter((b) => b.id !== bot.id && b.skills?.includes(id)).length
    if (
      !window.confirm(
        '保存后将从技能库删除此 Skill' +
          (used ? '，其他 ' + used + ' 个 Bot 也会移除该技能。' : '。') +
          ' 继续吗？',
      )
    )
      return
    setSkills(skills.filter((s) => s.id !== id))
    setDraft({ ...draft, skills: selected.filter((k) => k !== id) })
  }
  if (editing)
    return (
      <SkillEditor
        skill={editing}
        skills={skills}
        cancel={() => editSkill(undefined)}
        onSave={(skill) => {
          setSkills([...skills.filter((s) => s.id !== skill.id), skill])
          if (!selected.includes(skill.id)) setDraft({ ...draft, skills: [...selected, skill.id] })
          editSkill(undefined)
        }}
      />
    )
  return (
    <>
      <div className="cast-switch">
        <button aria-pressed={!tab} onClick={() => showSkills(false)}>
          角色与模型
        </button>
        <button aria-pressed={tab} onClick={() => showSkills(true)}>
          Skills · {selected.length}
        </button>
      </div>
      {tab ? (
        <SkillPicker
          busy={busy}
          skills={skills}
          selected={selected}
          edit={editSkill}
          remove={removeSkill}
          change={(skills) => setDraft({ ...draft, skills })}
        />
      ) : (
        <div className="bot-form cast-section">
          <div className="cast-pair">
            <label>
              名称
              <input
                required
                maxLength={28}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="悬疑编剧"
              />
            </label>
            <label>
              专长
              <input
                maxLength={80}
                value={draft.intro}
                onChange={(e) => setDraft({ ...draft, intro: e.target.value })}
                placeholder="设计误导与线索回收"
              />
            </label>
          </div>
          {conflict && <small role="alert">{conflict}</small>}
          <label>
            角色指令
            <textarea
              required
              maxLength={8000}
              value={draft.prompt}
              onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
              placeholder="这个 Bot 应该关注什么？如何参与讨论、提供建议？"
            />
          </label>
          <label>
            私聊快捷提问
            <input
              maxLength={240}
              value={draft.starter}
              onChange={(e) => setDraft({ ...draft, starter: e.target.value })}
              placeholder="真相揭晓前，观众能找到哪些线索？"
            />
          </label>
          <div className="cast-pair">
            <label>
              运行器
              <select
                aria-label="Bot 运行器"
                value={draft.runtime || ''}
                onChange={(e) => setDraft({ ...draft, runtime: e.target.value, model: '' })}
              >
                <option value="">跟随会话</option>
                {draft.runtime && !runtime && (
                  <option disabled value={draft.runtime}>
                    运行器不可用
                  </option>
                )}
                {enabled.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="cast-model">
              模型
              {runtime && runtime.kind !== 'dsh' ? (
                <ModelPicker
                  runtime={runtime}
                  key={runtime.id}
                  busy={runtimes.busy}
                  model={draft.model || ''}
                  onSelect={(model) => setDraft({ ...draft, model })}
                />
              ) : (
                <span>{draft.runtime ? '运行器默认' : '跟随会话'}</span>
              )}
            </div>
          </div>
          {bot.id &&
            (original ? (
              <button onClick={() => setDraft(original)}>恢复内置设定</button>
            ) : (
              <button
                className="cast-delete"
                onClick={() => {
                  if (window.confirm('从所有项目删除「' + bot.name + '」？') && bots.remove(bot.id)) onDone()
                }}
              >
                删除此 Bot…
              </button>
            ))}
        </div>
      )}
      <div className="cast-footer">
        <small>{bot.id ? '角色、模型和 Skills 在所有项目中同步。' : '新建后会自动加入当前写作群。'}</small>
        <button onClick={onDone}>取消</button>
        <button className="primary" disabled={!!conflict || !name || !draft.prompt.trim()} onClick={save}>
          保存 Bot
        </button>
      </div>
    </>
  )
}

const maxSkillBytes = 128 * 1024
function SkillPicker({
  busy,
  skills,
  selected,
  edit,
  remove,
  change,
}: {
  busy: boolean
  skills: Skill[]
  selected: string[]
  edit: (skill: Skill) => void
  remove: (id: string) => void
  change: (ids: string[]) => void
}) {
  const [installed, setInstalled] = useState<Installed[]>()
  const [reload, refresh] = useState(0)
  const [error, setError] = useState('')
  const [query, search] = useState('')
  const [issue, report] = useState('')
  const [onlySelected, setOnlySelected] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let mounted = true
    setError('')
    setInstalled(undefined)
    invoke<Installed[]>('local_skills')
      .then((rows) => {
        if (mounted) setInstalled(rows || [])
      })
      .catch((e) => {
        if (mounted) {
          setError(String(e))
          setInstalled([])
        }
      })
    return () => {
      mounted = false
    }
  }, [reload])
  async function importFile(file: File) {
    report('')
    try {
      if (file.size > maxSkillBytes) throw Error('文件超过 128 KiB，请缩短后再导入。')
      const raw = (await file.text()).replace(/\r\n/g, '\n').trim()
      const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(raw)
      const name =
        header?.[1]
          .match(/^name:\s*(.*)$/m)?.[1]
          .trim()
          .replace(/^["']|["']$/g, '') || file.name.replace(/\.md$/i, '')
      const prompt = raw.slice(header?.[0].length || 0).trim()
      if (!prompt || raw.includes('\0')) throw Error('请选择包含技能指令的 Markdown 文件。')
      edit({ id: '', name: name.slice(0, 72), prompt })
    } catch (e) {
      report(String(e))
    }
  }
  const q = query.toLocaleLowerCase().trim()
  const count = selected.filter((id) => id.startsWith('local:')).length
  const missing = installed
    ? selected.filter((id) => id.startsWith('local:') && !installed.some((r) => r.id === id))
    : []
  function row(item: Installed | Skill) {
    const { id, name } = item
    const checked = selected.includes(id)
    if (onlySelected && !checked) return null
    const local = id.startsWith('local:')
    const desc = 'description' in item ? item.description : item.prompt
    if (![name, desc].some((s) => s.toLocaleLowerCase().includes(q))) return null
    const editable = !local && !presets.some((s) => s.id === id)
    return (
      <div className="cast-skill" key={id}>
        <label>
          <input
            type="checkbox"
            aria-label={'绑定 ' + name}
            checked={checked}
            disabled={local && count >= 16 && !checked}
            onChange={() => change(checked ? selected.filter((s) => s !== id) : [...selected, id])}
          />
          <span>
            <strong>{name}</strong>
            <small title={desc}>{desc}</small>
          </span>
        </label>
        {editable && 'prompt' in item && (
          <>
            <button
              disabled={busy}
              className="cast-icon"
              aria-label={'编辑技能 ' + name}
              onClick={() => edit(item)}
            >
              <Icon name="pen" />
            </button>
            <button
              disabled={busy}
              className="cast-icon"
              aria-label={'删除技能 ' + name}
              onClick={() => remove(id)}
            >
              <Icon name="trash" />
            </button>
          </>
        )}
      </div>
    )
  }
  const writing = skills.map(row).filter(Boolean)
  const local = installed?.map(row).filter(Boolean)
  return (
    <>
      <div className="cast-toolbar">
        <input
          type="search"
          aria-label="搜索 Skills"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="搜索名称或说明"
        />
        <input
          type="file"
          ref={input}
          accept=".md,text/markdown"
          aria-label="选择技能文件"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void importFile(file)
          }}
        />
        <button onClick={() => input.current?.click()}>导入 SKILL.md</button>
        <button onClick={() => edit({ id: '', name: '', prompt: '' })}>＋ 新建技能</button>
      </div>
      <div className="cast-toolbar">
        <small>只发送所选技能的正文，不执行附属脚本。本机技能合计限 128 KiB。</small>
        <button aria-pressed={onlySelected} onClick={() => setOnlySelected(!onlySelected)}>
          只看已选
        </button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      <div className="cast-section">
        {writing.length > 0 && (
          <>
            <h3>写作技能</h3>
            {writing}
          </>
        )}
        <h3>
          本机 Skills · 已选 {count}/16{' '}
          <button disabled={!installed} onClick={() => refresh(reload + 1)}>
            刷新
          </button>
        </h3>
        {error && <p role="alert">本机技能读取失败，{error}</p>}
        {missing.map((id) => (
          <div className="cast-row" key={id}>
            <span>无法找到技能 {id.slice(6, 16)}…</span>
            <button onClick={() => change(selected.filter((s) => s !== id))}>解除绑定</button>
          </div>
        ))}
        {!installed ? (
          <p>正在查找本机技能…</p>
        ) : local?.length ? (
          local
        ) : (
          <p>{q || onlySelected ? '没有匹配的本机技能' : '未发现本机技能，可导入 SKILL.md。'}</p>
        )}
      </div>
    </>
  )
}
function SkillEditor({
  skill,
  skills,
  cancel,
  onSave,
}: {
  skill: Skill
  skills: Skill[]
  cancel: () => void
  onSave: (skill: Skill) => void
}) {
  const [name, setName] = useState(skill.name)
  const [prompt, setPrompt] = useState(skill.prompt)
  const issue = skills.some((s) => s.id !== skill.id && s.name === name.trim())
    ? '已有同名写作技能'
    : new TextEncoder().encode(prompt).byteLength > maxSkillBytes
      ? '内容超过 128 KiB'
      : ''
  return (
    <>
      <div className="bot-form cast-section">
        <h3>{skill.id ? '编辑技能' : '新建技能'}</h3>
        <label>
          技能名称
          <input
            value={name}
            maxLength={72}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如，悬念设计"
          />
        </label>
        <label>
          技能指令
          <textarea
            className="skill-content"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="描述使用这个技能时的工作步骤和输出要求…"
          />
        </label>
        {issue && <small role="alert">{issue}</small>}
      </div>
      <div className="cast-footer">
        <small>保存 Bot 后写入技能库，其他使用此技能的 Bot 也会同步更新。</small>
        <button onClick={cancel}>取消</button>
        <button
          className="primary"
          disabled={!!issue || !name.trim() || !prompt.trim()}
          onClick={() =>
            onSave({ id: skill.id || crypto.randomUUID(), name: name.trim(), prompt: prompt.trim() })
          }
        >
          添加到 Bot
        </button>
      </div>
    </>
  )
}
