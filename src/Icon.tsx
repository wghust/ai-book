const shapes = {
  copy: 'M9 9h12v12H9z M15 6V3H3v12h3',
  window: 'M3 4h18v16H3z M3 9h18 M6 6.5h.1 M9 6.5h.1 M12 12v5 M9.5 14.5h5',
  more: 'M5 12h.2 M12 12h.2 M19 12h.2',
  reply: 'M9 6l-6 6 6 6 M3 12h10c5 0 7 2 8 7',
  grid: 'M4.5 3.5h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Zm11 0h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Zm0 11h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Zm-11 0h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Z',
  compose: 'M12 4H5.5A2.5 2.5 0 0 0 3 6.5v12A2.5 2.5 0 0 0 5.5 21h12a2.5 2.5 0 0 0 2.5-2.5V12 M10 11.5l9.1-9.1a1.8 1.8 0 0 1 2.5 2.5L12.5 14 9 15z',
  inspector: 'M5 4.5h14a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 17V7A2.5 2.5 0 0 1 5 4.5z M15 5v14',
  gear: 'M9.7 4.5l.6-2h3.4l.6 2 1.6.7 2-.9 2.3 2.4-.9 1.9.7 1.6 2 .6v3.1l-2 .6-.7 1.6.9 1.9-2.3 2.3-2-.9-1.6.6-.6 2h-3.4l-.6-2-1.6-.6-2 .9-2.3-2.3.9-1.9-.7-1.6-2-.6v-3.1l2-.6.7-1.6-.9-1.9 2.3-2.4 2 .9z M15.7 12.2a3.7 3.7 0 1 1-7.4 0 3.7 3.7 0 0 1 7.4 0',
  switcher: 'M7 9l5-5 5 5 M7 15l5 5 5-5',
  focus: 'M8 4H4v4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M8 10h8 M8 14h6',
  unfocus: 'M4 8h4V4 M16 4v4h4 M20 16h-4v4 M8 20v-4H4',
  notebook: 'M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M8 3v18 M12 8h4',
  spark: 'M10 4C9 11 8 12 2 13c6 1 7 2 8 9 1-7 2-8 8-9-6-1-7-2-8-9Z M19 2v6 M16 5h6',
  plan: 'M4 5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M9 15l2 2 4-4',
  feather: 'M3 21L16 8 M7 17l1-6 7-7a4 4 0 0 1 6 6l-3 3h-4l2 2-2 2z',
  back: 'M10 6l-6 6 6 6 M5 12h15',
  trash: 'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
  zoomIn: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M15 15l6 6 M7 10h6 M10 7v6',
  zoomOut: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M15 15l6 6 M7 10h6',
  rotate: 'M20 10a8 8 0 1 0-2 8 M20 4v6h-6',
  fit: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  video: 'M3 5h13v14H3z M16 10l5-3v10l-5-3z',
  audio: 'M9 17V6l11-2v11 M9 9l11-2 M9 17c0 3-6 4-6 1s6-4 6-1 M20 15c0 3-6 4-6 1s6-4 6-1',
  image: 'M3 4h18v16H3z M4 17l5-5 3 3 4-6 5 7 M8 8h.1',
  pdf: 'M6 3h8l4 4v14H6z M14 3v5h4 M8 16c3-2 4-7 3-6s0 6 4 6c2 0-3-3-7 1',
  newPage: 'M13 21H5V3h9l4 4v5 M13 3v5h5 M18 14v7m-3.5-3.5h7',
  newFolder: 'M12 19H3V5h7l2 3h9v5 M18 14v7m-3.5-3.5h7',
  folder: 'M4.5 5H9l2.5 2.5h8A2.5 2.5 0 0 1 22 10v7.5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-10A2.5 2.5 0 0 1 4.5 5Z M2 10h20',
  right: 'M9 6l6 6-6 6',
  history: 'M3 10a9 9 0 1 1 1.4 7 M3 4v6h6 M12 7v5l3 2',
  settings:
    'M3 7h4m5 0h9M3 17h9m5 0h4 M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0 M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  send: 'M12 19V5m-6 6 6-6 6 6',
  stop: 'M7 7h10v10H7z',
  list: 'M9 6h11M9 12h11M9 18h8M4 6h.2M4 12h.2M4 18h.2',
  discuss: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-6 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  arrow: 'M5 12h14m-5-5 5 5-5 5',
  check: 'M5 12l4 4L19 6',
  outline: 'M5 4.5h14a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 17V7A2.5 2.5 0 0 1 5 4.5z M9 5v14 M5.5 8h.5 M5.5 11h.5 M5.5 14h.5',
  new: 'M12 5v14 M5 12h14',
  open: 'M3 17V6h7l2 2h8v3 M3 18l3-7h16l-3 7z',
  save: 'M4 15v3a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 18v-3 M12 3v12 M7.5 10.5 12 15l4.5-4.5',
  source: 'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 5l-4 14',
  find: 'M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0 M15 15l6 6',
  page: 'M7 2.5h6.5l5.5 5.6V20a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4a1.5 1.5 0 0 1 1.5-1.5Z M13 3v4a1.5 1.5 0 0 0 1.5 1.5h4 M8.5 12.5h7 M8.5 16h5',
  x: 'M6 6l12 12 M18 6L6 18',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  pen: 'M4 20l5-1 12-12-4-4L5 15z M14 6l4 4',
} as const
export type IconName = keyof typeof shapes
export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={shapes[name]} />
    </svg>
  )
}
