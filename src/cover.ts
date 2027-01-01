import { readConversation } from './conversation'
import { basename } from './useDocuments'

export type CoverSession = { root: string; key: string; name: string; runtime: string; model: string }

// Match the active room only. A private session must never be merged with group history.
export function coverSource(root: string, live?: CoverSession) {
  let session = live?.root === root ? live : undefined
  if (!session) {
    try {
      const project = JSON.stringify([root, null])
      const room = localStorage.getItem('book.room-active.' + project) ?? 'group'
      const scope = room === 'general' ? 'book.project-sessions.' + JSON.stringify(root)
        : 'book.room.' + JSON.stringify([project, room])
      const index = JSON.parse(localStorage.getItem(scope) || 'null')
      const item = index?.items.find((s: {key:string}) => s.key === index.active)
      if (item?.key) session = {
        root, key: item.key, runtime: item.runtime, model: '',
        name: room === 'group' ? localStorage.getItem('book.room-name.' + project) || '写作群' : '最近的私聊',
      }
    } catch { /* The author can still supply a brief. */ }
  }
  const messages = session ? readConversation(session.key).messages : []
  const history = messages.filter(m => !m.interrupted && (m.text.trim() || m.excerpt))
    .slice(-16).map(m => ({
      role: m.role,
      text: [m.member?.name, m.excerpt, m.text].filter(Boolean).join('\n').slice(0, 2000),
    }))
  return { session, history }
}

export function coverRequest(root: string, brief: string) {
  return [
    '为《' + basename(root) + '》设计一张竖版封面。提炼对话中的主题与具体意象，绘制有层次、有辨识度的原创插图。',
    '作者要求：' + (brief.trim() || '根据书名和对话构思，风格简练，突出书名。'),
    '精确排印书名，文字留足边距，不虚构作者、出版社或推荐语。画面铺满 800×1200，背景不透明。',
    '仅返回独立 SVG，根元素为 <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1200">。',
    '只用 g、rect、path、circle、ellipse、line、polygon、polyline、text、tspan、defs、linearGradient、radialGradient、stop，属性写在标签内。禁止 style、脚本、外链、图片、滤镜和 use。',
  ].join('\n')
}

const elements = new Set('g rect path circle ellipse line polygon polyline text tspan defs linearGradient radialGradient stop title desc'.split(' '))
const attributes = new Set(('id transform x y x1 x2 y1 y2 dx dy width height cx cy r rx ry fx fy points d opacity ' +
  'fill fill-rule fill-opacity stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-dasharray ' +
  'offset stop-color stop-opacity gradientUnits gradientTransform font-family font-size font-weight font-style ' +
  'text-anchor letter-spacing dominant-baseline textLength lengthAdjust').split(' '))

// Rebuild from inert XML. Never mount a model-supplied node or evaluate styles or external URLs.
export function coverSvg(reply: string) {
  const start = reply.indexOf('<svg')
  const end = reply.lastIndexOf('</svg>')
  const invalid = () => Error('运行器没有返回可用的 SVG 封面，请调整要求后重新生成。')
  if (start < 0 || end <= start || end - start > 250000) throw invalid()
  const source = reply.slice(start, end + 6)
  if (/<!DOCTYPE|<!ENTITY|<\?/i.test(source)) throw invalid()
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const svg = doc.documentElement
  if (svg.localName !== 'svg' || doc.querySelector('parsererror') || svg.querySelectorAll('*').length > 1800)
    throw invalid()
  const ns = 'http://www.w3.org/2000/svg'
  const output = document.createElementNS(ns, 'svg')
  output.setAttribute('viewBox', '0 0 800 1200')
  output.setAttribute('width', '800')
  output.setAttribute('height', '1200')
  function copy(from: Element, to: Element, depth: number) {
    if (depth > 32) throw invalid()
    for (const child of from.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && ['text', 'tspan'].includes(from.localName)) {
        to.append(document.createTextNode(child.textContent ?? ''))
      }
      if (!(child instanceof Element)) continue
      if (!elements.has(child.tagName)) throw invalid()
      const node = document.createElementNS(ns, child.tagName)
      for (const { name, value } of child.attributes) {
        if (!attributes.has(name)) continue
        if (/url|[\\:]/i.test(value) && !/^url\(#[\w-]+\)$/.test(value)) throw invalid()
        node.setAttribute(name, value)
      }
      to.append(node)
      copy(child, node, depth + 1)
    }
  }
  copy(svg, output, 0)
  if (!output.querySelector('rect, path, circle, polygon, ellipse, text')) throw invalid()
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(output))
}

export async function coverPreview(url: string) {
  const img = new Image()
  img.src = url
  try { await img.decode() } catch { throw Error('无法读取封面，请换一张图片或重新生成。') }
  const canvas = document.createElement('canvas')
  canvas.width = 800
  canvas.height = 1200
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('无法创建封面预览')
  const scale = Math.max(800 / img.naturalWidth, 1200 / img.naturalHeight)
  const width = img.naturalWidth * scale
  const height = img.naturalHeight * scale
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 800, 1200)
  ctx.drawImage(img, (800 - width) / 2, (1200 - height) / 2, width, height)
  return canvas.toDataURL('image/jpeg', .92)
}

export function uploadedCover(file: File) {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type) || file.size > 20 * 1024 * 1024)
    throw Error('请选择 20 MiB 以内的 PNG、JPEG 或 WebP 图片。')
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(Error('无法读取所选图片。'))
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(file)
  }).then(coverPreview)
}
