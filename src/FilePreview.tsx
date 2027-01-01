import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ImagePreview } from './ImagePreview'
import type { IconName } from './Icon'
import { basename } from './useDocuments'

export type PreviewKind = 'image' | 'html' | 'pdf' | 'video' | 'audio'
type Resource = { kind: PreviewKind; url: string; fallback_url?: string | null }
export type PreviewFile = { relative: string; kind: PreviewKind }
export function fileIcon(kind?: PreviewKind | null): IconName {
  return kind === 'html' ? 'source' : kind ?? 'page'
}

export function FilePreview({ root, file, autoPlay }: { root: string; file: PreviewFile; autoPlay: boolean }) {
  const [resource, setResource] = useState<Resource>()
  const [error, setError] = useState('')
  const name = basename(file.relative)
  useEffect(() => {
    let active = true
    invoke<Resource>('book_preview', { root, relative: file.relative })
      .then(result => { if (active) setResource(result) })
      .catch(reason => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [root, file.relative])
  let content
  if (error) content = <p role="alert">{error}</p>
  else if (!resource) content = <p role="status">正在打开…</p>
  else if (resource.kind === 'image') {
    content = <ImagePreview src={resource.url} name={name} onError={() => {
      if (resource.fallback_url) setResource({ ...resource, url: resource.fallback_url, fallback_url: null })
      else setError('系统无法预览这张图片，请检查文件内容或对应格式的解码支持。')
    }} />
  } else if (resource.kind === 'video' || resource.kind === 'audio') {
    const Player = resource.kind
    content = <Player className="media-player" src={resource.url} aria-label={name}
      controls playsInline autoPlay={autoPlay} preload="metadata"
      onError={() => setError('无法播放此文件，可能是文件损坏或当前系统不支持其编码。')} />
  } else {
    content = <iframe title={name} src={resource.url} sandbox={resource.kind === 'html' ? 'allow-same-origin' : undefined} />
  }
  return <section className={'file-preview preview-' + file.kind} aria-label={name + ' 只读预览'}>{content}</section>
}
