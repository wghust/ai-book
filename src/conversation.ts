import type { Message } from './ChatPane'

export function readConversation(key: string): { messages: Message[] } {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      Array.isArray(data?.messages) &&
      data.messages.every(
        (m: Message) => m && ['user', 'assistant'].includes(m.role) && typeof m.text === 'string',
      )
    )
      return data
  } catch {
    /* An unavailable history should not prevent writing. */
  }
  return { messages: [] }
}
