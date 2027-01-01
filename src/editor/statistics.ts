import { StateField, type Text } from '@codemirror/state'

// Count non-whitespace Unicode code points, including Markdown punctuation.
function count(doc: Text, from = 0, to = doc.length) {
  let total = 0
  const iter = doc.iterRange(from, to)
  while (!iter.next().done) {
    if (iter.lineBreak) continue
    for (const char of iter.value) if (!/\s/u.test(char)) total++
  }
  return total
}

export const characterCount = StateField.define<number>({
  create: state => count(state.doc),
  update(total, tr) {
    tr.changes.iterChanges((from, to, _a, _b, inserted) => {
      total += count(inserted) - count(tr.startState.doc, from, to)
    })
    return total
  },
})
