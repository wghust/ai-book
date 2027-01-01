export type FileAction = {
  kind: 'edit' | 'create'
  path: string
  content: string
  status?: string
  saved?: boolean
  digest?: string
  proposed?: boolean
}

// Only a completed turn is parsed for execution. Fenced examples remain ordinary Markdown.
export function parseReply(reply: string) {
  const actions: FileAction[] = []
  const lines: string[] = []
  let body: string[] = []
  let action: FileAction | undefined
  let fence = ''
  for (const line of reply.replace(/\r\n?/g, '\n').split('\n')) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!fence && !fenceMatch && line.startsWith(':::book-')) {
      if (line === ':::book-end' && action) {
        action.content = body.join('\n')
        actions.push(action)
        action = undefined
        continue
      }
      if (!action && (line === ':::book-edit' || /^:::book-(?:create|edit) \S/.test(line))) {
        action =
          line.startsWith(':::book-edit')
            ? { kind: 'edit', path: line.slice(12).trim(), content: '' }
            : { kind: 'create', path: line.slice(15).trim(), content: '' }
        body = []
        continue
      }
      throw Error('文稿操作格式不完整，本轮内容已保留在对话中。')
    }
    if (fenceMatch) {
      const [, marker, suffix] = fenceMatch
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length && !suffix.trim()) fence = ''
    }
    if (action) body.push(line)
    else lines.push(line)
  }
  if (action) throw Error('文稿内容未完整输出，本轮未写入文件。')
  return { text: lines.join('\n').trim(), actions }
}

export function streamingText(raw: string) {
  return raw
    .replace(/^:::handoff.*$/gm, '')
    .replace(/^:::book-edit$/gm, '正在起草当前文稿')
    .replace(/^:::book-(?:create|edit) (.+)$/gm, '正在起草 $1')
    .replace(/^:::book-end$/gm, '')
}
