import { expect, test } from 'vitest'
import { parseReply } from '../src/agentReply'

test('apply only complete operations and ignore examples in Markdown code fences', () => {
  const example = ['```md', ':::book-create example.md', '示例', ':::book-end', '```'].join('\n')
  const output = [
    example,
    ':::book-edit',
    '# 正文',
    '',
    example,
    ':::book-end',
    ':::book-create 草稿/概要.md',
    '内容',
    ':::book-end',
  ]
  const parsed = parseReply(output.join('\n'))
  expect(parsed.text).toBe(example)
  expect(parsed.actions).toEqual([
    { kind: 'edit', path: '', content: '# 正文\n\n' + example },
    { kind: 'create', path: '草稿/概要.md', content: '内容' },
  ])
  expect(() => parseReply(output.slice(0, -1).join('\n'))).toThrow('未完整')
})
