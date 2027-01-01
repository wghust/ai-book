import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type KeyboardEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Icon } from './Icon'
import { BotAvatar } from './BotAvatar'
import { basename } from './useDocuments'
import './mention.css'

type Member = { id: string; name: string; intro: string }
type Candidate = { kind: 'member'; bot: Member } | { kind: 'everyone' } | { kind: 'file'; path: string }
const allNames = ['所有人', 'everyone']
const fileToken = /[@＠]「((?:[^」]|」」)+)」/g
const addressPrefix = /[a-zA-Z0-9._%+-]/
const separator = /^[\s\p{P}\p{S}]/u
const pageSize = 30

export function references(text: string) {
  return [...new Set(Array.from(text.matchAll(fileToken), (m) => m[1].replaceAll('」」', '」')))]
}

function startsWithName(text: string, name: string) {
  return (
    name.length > 0 &&
    text.slice(0, name.length).toLowerCase() === name.toLowerCase() &&
    (text.length === name.length || separator.test(text.slice(name.length)))
  )
}

// Resolve against this room only. The longest name wins, including when it contains spaces.
export function mentionedBots(text: string, members: readonly { id: string; name: string }[]): string[] {
  if (!members.length) return []
  const ordered = [...members].sort((a, b) => b.name.length - a.name.length)
  const result = new Set<string>()
  const body = text.replace(fileToken, ' ')
  let end = 0
  for (const match of body.matchAll(/[@＠]/g)) {
    const at = match.index!
    if (at < end || (at > end && addressPrefix.test(body[at - 1]))) continue
    const tail = body.slice(at + 1)
    const member = ordered.find((m) => startsWithName(tail, m.name))
    const everyone = allNames.find((name) => startsWithName(tail, name))
    if (everyone && (!member || everyone.length >= member.name.length)) {
      for (const member of members) result.add(member.id)
      break
    }
    if (member) {
      result.add(member.id)
      end = at + 1 + member.name.length
    }
  }
  return [...result]
}

export function useFileMentions(
  root: string,
  field: RefObject<HTMLTextAreaElement>,
  input: string,
  setInput: (s: string) => void,
  members: readonly Member[] = [],
) {
  const [query, setQuery] = useState<{ start: number; end: number; text: string } | null>(null)
  const [files, setFiles] = useState<string[]>()
  const [issue, setIssue] = useState('')
  const [active, setActive] = useState(0)
  const cursor = useRef<number | null>(null)
  const opened = !!query
  useEffect(() => {
    if (!opened || !root) return
    let current = true
    setFiles(undefined)
    setIssue('')
    invoke<string[]>('manuscript_files', { root })
      .then((rows) => {
        if (current) setFiles(rows)
      })
      .catch((e) => {
        if (current) setIssue(String(e))
      })
    return () => {
      current = false
    }
  }, [root, opened])

  const matches: Candidate[] = []
  if (query) {
    const needle = query.text.toLowerCase()
    for (const bot of members) {
      const key = bot.name.toLowerCase()
      if (key === needle) matches.unshift({ kind: 'member', bot })
      else if (key.includes(needle)) matches.push({ kind: 'member', bot })
    }
    if (members.length && allNames.some((name) => name.includes(needle))) matches.push({ kind: 'everyone' })
    if (root && files) {
      for (const path of files) {
        if (path.toLowerCase().includes(needle)) matches.push({ kind: 'file', path })
      }
    }
  }

  function inspect(text: string, pos: number) {
    setActive(0)
    const prefix = text.slice(0, pos)
    const start = Math.max(prefix.lastIndexOf('@'), prefix.lastIndexOf('＠'))
    const tail = prefix.slice(start + 1)
    if (
      (!root && !members.length) ||
      start < 0 ||
      (start > 0 && addressPrefix.test(prefix[start - 1])) ||
      /[「」\n]/.test(tail) ||
      /[@＠]「(?:[^」]|」」)*$/.test(prefix.slice(0, start))
    ) {
      setQuery(null)
      return
    }
    // Don't reopen the menu as the user continues typing after a completed mention.
    const labels = members.length ? [...members.map((m) => m.name), ...allNames] : []
    if (
      labels.some((n) => tail.length > n.length && startsWithName(tail, n)) &&
      !labels.some((n) => n.toLowerCase().startsWith(tail.toLowerCase()))
    ) {
      setQuery(null)
      return
    }
    setQuery({ start, end: pos, text: tail })
  }
  useLayoutEffect(() => {
    if (cursor.current == null) return
    field.current?.focus()
    field.current?.setSelectionRange(cursor.current, cursor.current)
    cursor.current = null
  }, [field, input, query])
  function insert(start: number, end: number, token: string, open = false) {
    const text = input.slice(0, start) + token + input.slice(end)
    cursor.current = start + token.length
    setInput(text)
    if (open) inspect(text, cursor.current)
    else setQuery(null)
  }
  function trigger() {
    const el = field.current
    if (!el) return
    const pos = el.selectionStart
    insert(pos, el.selectionEnd, pos && !/\s/.test(input[pos - 1]) ? ' @' : '@', true)
  }
  function choose(candidate: Candidate) {
    if (!query) return
    const token =
      candidate.kind === 'file'
        ? '「' + candidate.path.replaceAll('」', '」」') + '」'
        : candidate.kind === 'everyone'
          ? '所有人'
          : candidate.bot.name
    insert(query.start, query.end, '@' + token + ' ')
  }
  const index = Math.min(active, Math.max(0, matches.length - 1))
  function keyboard(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!query || e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey) return false
    if (e.key === 'Escape') {
      setQuery(null)
    } else if (matches.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      setActive((index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
    } else if (matches.length && !e.shiftKey && (e.key === 'Tab' || e.key === 'Enter')) choose(matches[index])
    else return false
    e.preventDefault()
    return true
  }
  const offset = Math.floor(index / pageSize) * pageSize
  useEffect(() => {
    if (opened) document.getElementById('file-option-' + index)?.scrollIntoView?.({ block: 'nearest' })
  }, [opened, index, matches.length])
  const label = !members.length ? '引用书内文稿' : root ? '提及成员或引用文稿' : '提及群成员'
  const firstFile = matches.findIndex((m) => m.kind === 'file')
  return {
    trigger,
    inspect,
    keyboard,
    opened,
    close: () => setQuery(null),
    option: opened && matches.length ? 'file-option-' + index : undefined,
    list: query && (
      <div
        className="mention-list"
        role="listbox"
        id="book-mentions"
        aria-label={label}
        onMouseDown={(e) => e.preventDefault()}
      >
        {matches.length > 0 && (
          <small className="mention-head">
            {firstFile > 0 ? (
              <>
                <button type="button" tabIndex={-1} onClick={() => setActive(0)}>
                  群成员
                </button>
                <button type="button" tabIndex={-1} onClick={() => setActive(firstFile)}>
                  文稿
                </button>
              </>
            ) : firstFile === 0 ? (
              '引用文稿'
            ) : (
              '群成员'
            )}
            <span>
              {index + 1} / {matches.length}
            </span>
          </small>
        )}
        {offset > 0 && (
          <button type="button" tabIndex={-1} onClick={() => setActive(offset - 1)}>
            上一页
          </button>
        )}
        {matches.slice(offset, offset + pageSize).map((candidate, i) => {
          const isFile = candidate.kind === 'file'
          const name = isFile
            ? basename(candidate.path)
            : candidate.kind === 'member'
              ? candidate.bot.name
              : '所有人'
          const detail = isFile
            ? candidate.path.slice(0, Math.max(0, candidate.path.lastIndexOf('/')))
            : candidate.kind === 'member'
              ? candidate.bot.intro
              : '邀请全体成员发言'
          const title = isFile ? candidate.path : '@' + name
          return (
            <button
              type="button"
              key={candidate.kind === 'member' ? 'member:' + candidate.bot.id : candidate.kind + title}
              id={'file-option-' + (offset + i)}
              tabIndex={-1}
              title={title}
              aria-label={title}
              role="option"
              aria-selected={index === offset + i}
              onClick={() => choose(candidate)}
            >
              {candidate.kind === 'member' ? (
                <BotAvatar bot={candidate.bot} size={24} />
              ) : (
                <Icon name={isFile ? 'page' : 'discuss'} />
              )}
              <span>
                {name}
                {detail && <small>{detail}</small>}
              </span>
            </button>
          )
        })}
        {offset + pageSize < matches.length && (
          <button type="button" tabIndex={-1} onClick={() => setActive(offset + pageSize)}>
            下一页
          </button>
        )}
        {root && issue ? (
          <small title={issue}>{issue}</small>
        ) : root && !files ? (
          <small>正在读取目录…</small>
        ) : (
          !matches.length && (
            <small>
              {!members.length
                ? '未找到 Markdown 或 TXT 文稿'
                : root
                  ? '没有匹配的成员或文稿'
                  : '没有匹配的群成员'}
            </small>
          )
        )}
      </div>
    ),
  }
}
