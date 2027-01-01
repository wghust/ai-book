import type { RunTrace } from './RunProgress'

export type RunEvent = {
  kind: 'stage' | 'model' | 'context' | 'retry' | 'summary' | 'note' | 'delta'
  text: string
}

// A short, public review objective can arrive in pieces before the main answer.
// Remove only the first control line, never similar text quoted in the manuscript.
export function separateFocus(text: string, streaming = false) {
  const start = text.trimStart()
  const marker = ':::book-focus'
  if (streaming && marker.startsWith(start)) return { text: '' }
  const match = /^:::book-focus[ \t]+([^\r\n]*)(?:\r?\n|$)/.exec(start)
  if (!match) return { text }
  return { focus: match[1].trim().slice(0, 500), text: start.slice(match[0].length).trimStart() }
}

export function progress(trace: RunTrace, event: RunEvent): RunTrace {
  const { text, kind } = event
  switch (kind) {
    case 'model':
    case 'context':
      return { ...trace, [kind]: text }
    case 'stage':
      return { ...trace, stage: text, retry: undefined }
    case 'retry':
      return { ...trace, stage: '正在重试', retry: text, lastRetry: text }
    case 'note':
    case 'summary':
      return { ...trace, stage: '思考中', retry: undefined, [kind]: ((trace[kind] || '') + text).slice(-8000) }
    case 'delta':
      return { ...trace, stage: '正在回复', retry: undefined }
  }
}

export function completed(trace: RunTrace, stage: string): RunTrace {
  return { ...trace, elapsed: Math.max(0, Math.floor((Date.now() - trace.started) / 1000)), stage }
}
