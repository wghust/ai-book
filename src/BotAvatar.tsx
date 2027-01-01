const icons: Record<string, [string, string, string]> = {
  group: [
    '#45b9ff',
    '#0966ea',
    'M8 17v-1c0-4 8-4 8 0v1H8z M14.6 9a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 1 1 5.2 0 M6 16H3c0-2.8 1.2-4 4-4 M18 16h3c0-2.8-1.2-4-4-4 M5.6 10a1.6 1.6 0 1 1 .1-3.2 M18.4 10a1.6 1.6 0 1 0-.1-3.2',
  ],
  story: [
    '#9c8cff',
    '#6241cf',
    'M4 10h16v8a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 18z M4 10l-.8-3.7L19 3l.8 3.7L4 10 M7 5.6l2.8 3.1 M13 4.4l2.7 3 M8 14h8 M8 16.7h5',
  ],
  character: [
    '#ff9b75',
    '#e54b53',
    'M13 4c-4.8 0-7 3.6-7 7v1l-2 3h3v3h4v2 M16 20v-4c2-1.6 3-3 3-6 0-3.5-2.8-6-6-6 M10 10h.4',
  ],
  voice: [
    '#32cdb8',
    '#008477',
    'M10 5c-4 0-7 2-7 5 0 1.7.9 3 2.5 4L5 17l3.6-2.2H10c4 0 7-2 7-4.8s-3-5-7-5z M11.5 17c1.4.8 2.9 1 4.5.6l3 2-.2-3.1c2.8-1.8 2.8-5 .4-6.7 M7 10h.1 M10 10h.1 M13 10h.1',
  ],
  continuity: [
    '#589aff',
    '#3450bd',
    'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z M15.4 15.4l4.8 4.8 M7.5 10.5l2 2 3.5-4',
  ],
  general: [
    '#a4abba',
    '#4b556b',
    'M10 4C9 11 8 12 2 13c6 1 7 2 8 9 1-7 2-8 8-9-6-1-7-2-8-9Z M19 2v6 M16 5h6',
  ],
}
const colors = [
  ['#ec849e', '#b43264'],
  ['#52bcdd', '#176896'],
  ['#bb8ff2', '#7546be'],
  ['#f4a548', '#ba581a'],
  ['#62c79a', '#167a56'],
]
export function BotAvatar({ bot, size = 32 }: { bot: { id: string; name: string }; size?: number }) {
  const code = Array.from(bot.id).reduce((n, c) => n + c.charCodeAt(0), 0)
  const [top, bottom, path] = icons[bot.id] ?? colors[code % colors.length]
  return (
    <span
      className="bot-avatar"
      aria-hidden="true"
      style={{
        display: 'inline-grid',
        placeItems: 'center',
        flex: 'none',
        width: size,
        height: size,
        borderRadius: '50%',
        color: 'white',
        background: 'linear-gradient(155deg,' + top + ',' + bottom + ')',
        fontSize: Math.round(size * 0.46),
        fontWeight: 600,
        boxShadow: 'inset 0 0 0 .5px #0001,inset 0 1px 1px #ffffff36',
      }}
    >
      {path ? (
        <svg
          style={{ width: '76%', height: '76%' }}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={path} />
        </svg>
      ) : (
        Array.from(bot.name)[0]
      )}
    </span>
  )
}
