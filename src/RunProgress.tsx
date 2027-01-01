import { memo, useEffect, useId, useState } from 'react'
import { Icon } from './Icon'
import { ReplyText } from './ReplyText'
import './run-progress.css'

export type RunTrace = {
  started: number
  elapsed?: number
  stage: string
  model?: string
  context?: string
  assignment?: string
  summary?: string
  note?: string
  focus?: string
  retry?: string
  lastRetry?: string
}

type Props = { trace: RunTrace; active: boolean }

export function RunProgress({ trace, active }: Props) {
  // A new speaker or a finished turn has its own disclosure and timer state.
  return <Progress key={trace.started + (active ? '-live' : '-final')} trace={trace} active={active} />
}

function Progress({ trace, active }: Props) {
  const details = useId()
  const [expanded, setExpanded] = useState(active)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [active])

  const duration = active ? (now - trace.started) / 1000 : trace.elapsed
  const seconds = duration != null && Number.isFinite(duration) ? Math.max(0, Math.floor(duration)) : null
  const summary = trace.summary?.trim()
  const title = active ? trace.stage : summary ? '思考摘要' : trace.focus ? '审阅重点' : trace.note ? '工作进展' : '处理详情'
  const slow = active && seconds != null && seconds >= 45 && !/回复|写入|保存/.test(trace.stage)
  const updates = [
    ['审阅重点', trace.focus?.trim()],
    ['工作进展', trace.note?.trim()],
    ['思考摘要', summary],
  ] as const

  return (
    <div className="run-progress" data-active={active || undefined}>
      <button
        type="button"
        className="run-toggle"
        aria-controls={details}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {active && <span className="run-spinner" aria-hidden="true" />}
        <span className="run-stage" role={active ? 'status' : undefined}>
          {title}
        </span>
        {seconds != null && (
          <span
            className="run-duration"
            role={active ? 'timer' : undefined}
            aria-live="off"
            title="本轮总用时，包含等待时间"
          >
            {active ? '总用时 ' : ' · '}
            {seconds} 秒
          </span>
        )}
        <Icon name="right" />
      </button>
      {active && trace.retry && (
        <div className="run-retry" role="status">
          {trace.retry}
        </div>
      )}
      <div className="run-details" id={details} hidden={!expanded}>
        {expanded && (
          <>
            {!active && <div>最后阶段 · {trace.stage}</div>}
            {trace.model && <div>模型 · {trace.model}</div>}
            {trace.context && <div>{trace.context}</div>}
            {active && trace.assignment && !trace.focus && !trace.note && !summary && (
              <div>{trace.assignment}</div>
            )}
            {!active && (trace.lastRetry || trace.retry) && <div>重试记录 · {trace.lastRetry || trace.retry}</div>}
            {updates.map(
              ([label, text]) => text && <Update key={label} label={label} text={text} active={active} />,
            )}
            {slow && (
              <div className="run-hint">
                若长时间没有新进展，可点「停止」，检查网络和运行器登录状态后重试。
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const Update = memo(function Update({
  label,
  text,
  active,
}: {
  label: string
  text: string
  active: boolean
}) {
  const [full, setFull] = useState(false)
  const more = useId()
  const long = active && (text.length > 130 || text.split('\n', 5).length > 4)
  const preview = long && !full
  return (
    <div className="run-update">
      <div className="run-label">
        {label}
        {long && (
          <button
            type="button"
            aria-expanded={full}
            aria-controls={more}
            aria-label={(full ? '收起' : '展开') + label}
            onClick={() => setFull(!full)}
          >
            {full ? '收起' : '展开'}
          </button>
        )}
      </div>
      <div id={more}>
        {preview ? (
          '…' +
          text
            .slice(-108)
            .replace(/^[\uDC00-\uDFFF]/, '')
            .split('\n')
            .slice(-4)
            .join('\n')
        ) : (
          <ReplyText text={text} />
        )}
      </div>
    </div>
  )
})
