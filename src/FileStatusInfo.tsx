import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

type FileInfo = { bytes: number; modified_ms: number | null }
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})
function fileSize(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let size = bytes
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++ }
  return Number(size.toFixed(1)) + ' ' + units[unit]
}

export function FileStatusInfo({ root, relative, id, refresh }: {
  root: string; relative?: string; id?: string; refresh: number
}) {
  const [info, setInfo] = useState<FileInfo | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const args = relative ? { root, relative } : { id }
    invoke<FileInfo>('file_info', args).then(result => {
      if (active) { setInfo(result); setError('') }
    }).catch(reason => {
      if (active) { setInfo(null); setError(String(reason)) }
    })
    return () => { active = false }
  }, [root, relative, id, refresh])
  const date = info?.modified_ms != null ? new Date(info.modified_ms) : null
  return <div className="file-info" aria-label="当前文件信息">
    {info && <span title={info.bytes + ' 字节'}>{fileSize(info.bytes)}</span>}
    {date && <time dateTime={date.toISOString()}>最近修改 {dateFormat.format(date)}</time>}
    {error && <span title={error}>无法读取文件信息</span>}
  </div>
}
