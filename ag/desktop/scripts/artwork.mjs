import { components, connectors, optional } from './extension-artwork.mjs'
import { strikeGrid, strikeIcon, strikeMiter, strikeStroke } from '../assets/strike.ts'

// Hand-drawn on the same 24-unit grid as AG's command controls. White space
// is transparent, including the counters of solid signs. A pair of paths
// denotes a stroked shape and an optional solid detail. No user SVG is parsed.
const plus = 'M12 4V20M4 12H20'
const check = 'M3 12L9 18L21 6'
const cross = 'M5 5L19 19M19 5L5 19'
const panel = 'M3 4H21V20H3Z'
const file = 'M5 2H14L20 8V22H5ZM14 2V8H20'
const lens = 'M3 7L7 3H13L17 7V13L13 17H7L3 13ZM15 15L21 21'
const arrow = 'M5 19L19 5M7 5H19V17'
const mail = 'M3 5H21V19H3ZM3 6L12 13L21 6'
const warning = 'M12 7V13M12 17V17.4'
const eye = 'M2 12L8 5H16L22 12L16 19H8ZM9 9H15V15H9Z'
const skip = 'M3 3L21 21'
const hand = 'M3 10H8L12 3H14V10H21L18 20H3ZM8 10V20'
const cursor = 'M4 3L20 12L13 13L17 20L14 22L10 15L5 20Z'
const person = 'M8 3H16V11H8ZM4 21V18L7 15H17L20 18V21'
const box = 'M3 3H21V21H3Z'
const archive = 'M2 4H22V9H2ZM4 9V20H20V9M10 13H14'
const folder = 'M2 5H10L13 8H22V20H2Z'
const spark = 'M12 2L15 9L22 12L15 15L12 22L9 15L2 12L9 9Z'
const pin = 'M7 3H17M9 3V10L5 14V15H19V14L15 10V3M12 15V22'
const wifi = 'M2 8L7 4H17L22 8M6 12L9 9H15L18 12M9 16L11 14H13L15 16M12 20V20.5'
const speaker = 'M3 9H7L13 4V20L7 15H3Z'
const mic = 'M9 3H15V14H9ZM5 10V14L8 18H16L19 14V10M12 18V22'
const terminal = panel + 'M6 8L10 12L6 16M13 16H17'
const code = 'M7 6L2 12L7 18M17 6L22 12L17 18M14 3L10 21'
const expand = 'M3 9V3H9M15 3H21V9M21 15V21H15M9 21H3V15'
const paths = {
  'layers-outline': 'M2 8L12 3L22 8L12 13ZM3 13L12 17.5L21 13M3 17L12 21.5L21 17',
  'new-chat-outline': 'M20 14V20H3V4H11M8 15L9 11L18 2L22 6L13 15Z',
  'search-outline': lens,
  'eye-outline': eye,
  'eye-off-outline': eye + skip,
  'globe-outline': 'M2 8L8 2H16L22 8V16L16 22H8L2 16ZM11 3L8 10V14L11 21M13 3L16 10V14L13 21M3 12H21',
  'settings-outline':
    'M9 2H15L16 5L20 6L22 10L20 12L22 15L19 19H16L15 22H9L8 19H5L2 15L4 12L2 9L5 5H8ZM9 9H15V15H9Z',
  'panel-left-outline': panel + 'M9 5V19',
  'ellipsis-outline': ['', 'M2 10H6V14H2ZM10 10H14V14H10ZM18 10H22V14H18Z'],
  'plus-outline': plus,
  'check-outline': check,
  'mail-unread-outline': ['M20 13V20H3V6H12M3 7L12 14L16 11', 'M16 3H22V9H16Z'],
  'mail-read-outline': mail,
  'branch-outline': 'M4 3H9V8H4ZM15 4H20V9H15ZM4 16H9V21H4ZM6.5 8V16M17.5 9V12H7',
  'chevron-down-outline': 'M5 9L12 16L19 9',
  'chevron-left-outline': 'M15 5L8 12L15 19',
  'chevron-right-outline': 'M9 5L16 12L9 19',
  'triangle-right-fill': ['', 'M6 3L20 12L6 21Z'],
  'chevron-up-outline': 'M5 15L12 8L19 15',
  'close-outline': cross,
  'close-fill': ['', 'M4 6L6 4L12 10L18 4L20 6L14 12L20 18L18 20L12 14L6 20L4 18L10 12Z'],
  'close-circle-fill': ['', box + 'M6 8L8 6L12 10L16 6L18 8L14 12L18 16L16 18L12 14L8 18L6 16L10 12Z'],
  'copy-outline': 'M8 8H21V21H8ZM16 4V3H3V16H4',
  'refresh-outline': 'M20 9L15 4H7L3 9V11M20 3V9H14M4 15L9 20H17L21 15V13M4 21V15H10',
  'like-outline': hand,
  'like-fill': ['', 'M3 10H7V20H3ZM9 10L13 3H15V10H22L19 20H9Z'],
  'dislike-outline': 'M3 4H18L21 14H14V21H12L8 14H3ZM8 4V14',
  'dislike-fill': ['', 'M3 4H7V14H3ZM9 4H19L22 14H15V21H13L9 14Z'],
  'share-outline': 'M3 12V21H21V12M12 15V3M6 9L12 3L18 9',
  'deliver-doc': 'M4 3H13L18 8V11M4 3V21H10M12 17H22M18 13L22 17L18 21M8 9H12',
  'edit-outline': 'M3 21L4 15L17 2L22 7L9 20ZM14 5L19 10M15 21H21',
  'think-outline': 'M9 17V15L5 11V7L9 3H15L19 7V11L15 15V17ZM10 21H14M12 16V12L10 10M12 12L14 10',
  'agent-preset-outline': 'M3 7H21V19H3ZM12 3V7M8 12V14M16 12V14M7 19V21M17 19V21',
  'hub-outline': 'M3 3H9V9H3ZM15 3H21V9H15ZM3 15H9V21H3ZM15 15H21V21H15ZM9 6H15M6 9V15M18 9V15M9 18H15',
  'browse-outline': panel + 'M3 9H21M7 13H11M7 16H16',
  'context-injection-outline': 'M4 3H20V8M4 3V21H20V16M21 12H10M14 8L10 12L14 16',
  'link-outline': 'M10 7L14 3H18L21 6V10L17 14M7 10L3 14V18L6 21H10L14 17M8 16L16 8',
  'right-up-outline': arrow,
  'enhance-outline': 'M3 19L13 9L16 12L6 22ZM17 2V7M14.5 4.5H19.5M20 15V19M18 17H22M5 5V9M3 7H7',
  'trash-outline': 'M3 6H21M9 6V3H15V6M6 6V21H18V6M10 10V17M14 10V17',
  'warning-outline': box + warning,
  'check-circle-fill': ['', box + 'M5 12L7 10L11 14L17 7L19 9L11 18Z'],
  'warning-triangle-outline': 'M2 21L12 3L22 21ZM12 10V14M12 17.5V18',
  'user-outline': person,
  'users-outline': 'M6 4H13V11H6ZM2 20V17L5 14H14L17 17V20M17 5H20V11H17M19 14L22 17V20',
  'paper-plane-outline': 'M2 10L22 3L15 21L10 14ZM10 14L21 4',
  'stop-fill': ['', 'M4 4H20V20H4Z'],
  'paperclip-outline': 'M17 10L9 18H7L6 17V15L17 4H20L22 6V9L10 21H5L2 18V13L12 3',
  'loading-outline': 'M20 13V16L16 20H8L4 16V8L8 4H12',
  'download-outline': 'M12 3V16M6 10L12 16L18 10M3 17V21H21V17',
  'upload-outline': 'M12 3V16M6 9L12 3L18 9M3 17V21H21V17',
  'play-outline': 'M6 3L20 12L6 21Z',
  'pause-outline': 'M6 4H9V20H6ZM15 4H18V20H15Z',
  'speaker-outline': speaker + 'M17 9L19 12L17 15M19 5L22 10V14L19 19',
  'fullscreen-outline': expand,
  'code-outline': code,
  'cordis-plugin-outline': 'M6 9H18V14L14 18H10L6 14ZM9 4V9M15 4V9M12 18V22',
  'api-outline': 'M6 6H3V18H6M18 6H21V18H18M8 9L11 12L8 15M14 15H16',
  'personalization-outline': 'M3 6H21V11H3ZM18 11V14H12V17M10 17H14V22H10Z',
  'project-add-outline': 'M13 20H2V5H10L13 8H22V11M18 13V21M14 17H22',
  'folder-open-outline': 'M2 18V4H10L13 7H21V10M2 20L6 10H22L18 20Z',
  'folder-open': ['', 'M2 18V4H10L13 7H21V9H5ZM2 21L6 11H23L19 21Z'],
  'folder-close': folder,
  'tree-corner': 'M5 4V17H20',
  'light-outline': 'M8 8H16V16H8ZM12 2V4M12 20V22M2 12H4M20 12H22M5 5L6 6M18 18L19 19M5 19L6 18M18 6L19 5',
  'dark-outline': 'M14 3L10 8V13L15 17H21L17 21H8L3 16V8L8 3Z',
  'followsystem-outline': [panel + 'M8 23H16', 'M12 4H21V20H12Z'],
  'data-outline': 'M3 3V21H21M8 16V12M13 16V5M18 16V9',
  'database-outline': 'M3 4H21V20H3ZM3 9H21M3 15H21M7 6.5H8M7 12H8M7 17.5H8',
  'clock-outline': 'M2 8L8 2H16L22 8V16L16 22H8L2 16ZM12 6V12L16 15',
  'gauge-outline': 'M3 18V11L8 6H16L21 11V18H3ZM12 16L16 10M7 13V14',
  'send-outline': 'M12 21V4M4 12L12 4L20 12',
  'queue-outline': 'M3 5H21M3 11H12M3 17H10M15 10L22 15L15 20Z',
  'checklist-outline': 'M2 5L4 7L8 3M11 5H21M2 12L4 14L8 10M11 12H21M2 19L4 21L8 17M11 19H21',
  'list-pen-outline': 'M3 4H20M3 10H11M3 16H6M10 21L11 17L19 9L22 12L14 20Z',
  'files-diff-outline': 'M4 2H14L20 8V22H4ZM14 2V8H20M7 10H12M9.5 7.5V12.5M8 17H16',
  'goal-outline': 'M12 2V6M12 18V22M2 12H6M18 12H22M5 5H19V19H5ZM10 10H14V14H10Z',
  sparkle: spark,
  'inspect-outline': lens + 'M7 10H13M10 7V13',
  'skill-outline': 'M4 3H20V20L12 15L4 20ZM8 8H16M8 11H12',
  'question-outline': 'M5 8V6L8 3H16L19 6V10L12 14V16M12 20V21',
  'info-outline': box + 'M10 11H12V17M10 17H14M12 7V7.5',
  'plugin-pinwheel-outline': 'M12 11V3H5V6L12 12H21V5H18L12 12V21H19V18L12 12H3V19H6L12 12',
  'alarm-clock-outline':
    'M4 10L8 6H16L20 10V16L16 20H8L4 16ZM2 6L6 2M18 2L22 6M6 19L4 21M18 19L20 21M12 10V14H15',
  'archive-outline': archive,
  'wrap-lines-outline': 'M3 5H21M3 11H18L21 14V16L18 19H11M14 16L11 19L14 22M3 19H6',
  'nowrap-fill': ['', 'M2 4H22V7H2ZM2 11H17V8L22 12L17 16V14H2ZM2 18H13V21H2Z'],
  'wrap-fill': ['', 'M2 3H22V6H2ZM2 10H22V20H14V23L9 19L14 15V17H19V13H2ZM2 17H6V20H2Z'],
  'compare-split-outline': panel + 'M12 4V20M6 9H9M15 9H18M6 14H9M15 14H18',
  'plan-outline': 'M4 3H20V21H4ZM8 8H16M8 12H16M8 16H12',
  'compact-outline': 'M3 9H9V3M4 4L9 9M15 3V9H21M15 9L20 4M3 15H9V21M4 20L9 15M15 21V15H21M15 15L20 20',
  'shield-outline': 'M4 4L12 2L20 4V15L12 22L4 15ZM8 11L11 14L16 9',
  'check-circle-outline': box + 'M7 12L11 16L17 8',
  'unarchive-outline': 'M2 3H22V8H2ZM4 8V21H20V8M12 17V11M9 14L12 11L15 14',
  'pin-outline': pin,
  'pin-fill': ['M12 15V22', 'M6 2H18V5H16V10L20 14V16H4V14L8 10V5H6Z'],
  'flat-list-outline': 'M3 5H5M9 5H21M3 12H5M9 12H21M3 19H5M9 19H21',
  'workspace-tree-outline': 'M3 3H9V9H3ZM6 9V19H13M6 12H13M14 10H20V14H14ZM14 17H20V21H14Z',
  'chevrons-up-down-outline': 'M6 9L12 3L18 9M6 15L12 21L18 15',
  'drag-handle-outline': 'M5 9H19M5 15H19',
  'drag-dots-fill': [
    '',
    'M6 3H10V7H6ZM14 3H18V7H14ZM6 10H10V14H6ZM14 10H18V14H14ZM6 17H10V21H6ZM14 17H18V21H14Z'
  ],
  'archive-off-outline': archive + skip,
  'archive-check-outline': 'M2 3H22V8H2ZM4 8V21H20V8M8 14L11 17L16 12',
  'sliders-two-outline': 'M3 7H7M7 4H12V10H7ZM12 7H21M3 17H13M13 14H18V20H13ZM18 17H21',
  'microphone-outline': mic,
  'apps-add-outline': 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM17.5 14V21M14 17.5H21',
  'apps-add-compact-outline': ['M17 13V21M13 17H21', 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3Z'],
  'cursor-outline': cursor,
  'keyboard-outline': panel + 'M7 9H8M12 9H13M17 9H18M7 12H8M12 12H13M17 12H18M8 16H16',
  'screenshot-outline': expand + 'M7 8H17V16H7Z',
  'window-outline': panel + 'M3 9H21',
  'terminal-outline': terminal,
  'agents-outline': 'M2 9H16V20H2ZM6 14V15M12 14V15M7 5H21V16M9 6V9',
  'quote-outline': 'M3 5H10V12L6 18H3L6 12H3ZM14 5H21V12L17 18H14L17 12H14Z',
  'save-outline': 'M3 3H17L21 7V21H3ZM8 3V9H16V3M8 21V14H16V21',
  'wifi-outline': wifi,
  'wifi-off-outline': wifi + skip,
  'remote-connection-outline': 'M3 4H16V10M3 4V15H9M12 13H21V21H12ZM13 8L7 12M7 8L13 12'
}
export { paths as symbols }

// VI-00149. Resolve by the exact product id, before applying the 24-unit
// fallback. Keep distinct states (read/unread, open/closed, pinned/unpinned)
// and leave tools without an equivalent drawing in their original family.
const productGlyphs = {
  'layers-outline': 'models',
  'new-chat-outline': 'compose',
  'search-outline': 'search',
  'eye-off-outline': 'hide',
  'settings-outline': 'options',
  'panel-left-outline': 'panes',
  'ellipsis-outline': 'more',
  'plus-outline': 'add',
  'check-outline': 'check',
  'mail-read-outline': 'mail',
  'branch-outline': 'split',
  'chevron-down-outline': 'down',
  'chevron-left-outline': 'back',
  'chevron-right-outline': 'right',
  'close-outline': 'close',
  'copy-outline': 'copy',
  'refresh-outline': 'retry',
  'think-outline': 'reason',
  'browse-outline': 'browser',
  'right-up-outline': 'link',
  'trash-outline': 'trash',
  'warning-outline': 'warning',
  'warning-triangle-outline': 'warning',
  'user-outline': 'account',
  'stop-fill': 'stop',
  'paperclip-outline': 'attach',
  'download-outline': 'download',
  'pause-outline': 'pause',
  'cordis-plugin-outline': 'plug',
  'folder-close': 'folder',
  'send-outline': 'send',
  'checklist-outline': 'task',
  'info-outline': 'info',
  'alarm-clock-outline': 'schedule',
  'pin-outline': 'pin',
  'flat-list-outline': 'list',
  'drag-dots-fill': 'drag',
  'sliders-two-outline': 'options',
  'microphone-outline': 'voice',
  'terminal-outline': 'terminal'
}

// AG's shared React Icon names. In particular "link" means connecting a
// tool, whereas "external" leaves the app. Connector ids are never aliases.
const nativeGlyphs = {
  art: 'image',
  tools: 'tool',
  terminal: 'terminal',
  search: 'search',
  check: 'check',
  sessions: 'chat',
  pin: 'pin',
  fork: 'split',
  send: 'send',
  context: 'list',
  effort: 'options',
  user: 'account',
  group: 'models',
  graph: 'graph',
  memory: 'memory',
  settings: 'options',
  close: 'close',
  refresh: 'retry',
  external: 'link',
  down: 'down',
  back: 'back',
  stop: 'stop',
  add: 'add'
}

// Each first-party extension has its own mark. A contributed package, even
// with the same translated display name, retains its publisher's artwork.
export const plugins = {
  subagent: 'M9 2H15V8H9ZM3 16H9V22H3ZM15 16H21V22H15ZM12 8V12M6 16V12H18V16',
  'web-search': 'M2 7L7 2H13L18 7V13L13 18H7L2 13ZM10 3V17M3 10H17M15 15L22 22',
  'agent-loop': 'M3 12V6H20M16 2L20 6L16 10M21 12V18H4M8 14L4 18L8 22',
  shell: 'M3 4L11 12L3 20M13 20H22',
  'cua-bundle': 'M8 20H3V3H21V10M3 8H21M10 10L22 15L17 17L15 22Z',
  'experimental-voice-input-bundle': 'M3 10V14M7.5 6V18M12 2V22M16.5 7V17M21 10V14',
  'read-aloud-bundle': speaker + 'M17 8V16M21 5V19',
  'experimental-plugin-market-bundle': 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM17.5 14V21M14 17.5H21',
  'experimental-forge-bundle': 'M3 3H21L13 11H21L11 21H3L12 12H3Z',
  'client-ui-connectors': 'M2 8H10V16H2ZM14 8H22V16H14ZM10 10H14M10 14H14M6 8V3M18 16V21',
  'experimental-inspector-profile': lens + 'M6 12V10M10 12V6M14 12V9',
  'experimental-auto-review': 'M4 3H15L20 8V13M4 3V21H9M8 8H12M8 12H14M12 18L15 21L22 14',
  timeline: 'M2 12H22M5 12V4H9M12 12V20H16M19 12V6',
  'experimental-terminal-bundle': terminal,
  'experimental-cot-translation-bundle': 'M2 6H15M8 3V6M5 9L11 15M12 6L10 11L3 17M12 21L17 10L22 21M14 18H20',
  'experimental-session-titles-bundle': 'M2 4H22V18H12L7 22V18H2ZM8 8H16M12 8V14',
  'experimental-badge-skill-bundle': 'M5 2H19V14L12 19L5 14ZM9 17V22L12 20L15 22V17M9 9L11 11L15 6',
  'office-frame-forwarding-bundle': 'M19 16V21H3V4H10M8 16L20 4M14 4H20V10',
  'session-auto-resume': 'M21 12V18L17 22H7L2 17V7L7 2H17L21 6M15 6H21V2M10 8L16 12L10 16Z',
  'subagent-codex': 'M4 2H20V22H4ZM9 8L13 12L9 16M15 16H17',
  'subagent-claude-code': 'M3 3H21V21H3ZM8 12H16M12 8V16M9 9L15 15M15 9L9 15'
}
const leaf = 'M3 2H15L21 8V22H3ZM15 2V8H21'
export const files = {
  other: leaf + 'M7 12H16M7 17H13',
  code: leaf + 'M9 11L6 14L9 17M15 11L18 14L15 17',
  excel: leaf + 'M3 11H21M3 16H21M10 11V22',
  folder,
  html: leaf + 'M12 10L9 18M16 12L18 14L16 16',
  image: leaf + 'M4 19L9 13L13 17L16 14L20 18M8 7V8',
  markdown: 'M2 4H22V20H2ZM6 15V9L9 12L12 9V15M17 9V15M15 13L17 15L19 13',
  pdf: leaf + 'M8 18V11H14L16 13L14 15H8',
  ppt: leaf + 'M7 15H16V11H7ZM11 15V18M9 18H13',
  video: leaf + 'M10 11L16 15L10 19Z',
  word: leaf + 'M7 11L9 18L12 14L15 18L17 11'
}

// The app follows the user's System / Light / Dark choice. Registering a
// custom DSH theme just for icons would force a fixed theme. Resolve the
// public data-icon ids in the AG stylesheet instead and leave new ids alone.
function mask(drawing, weight = 1.8) {
  const strike = !!drawing.id
  const grid = strike ? strikeGrid : 24
  const [stroke, solid] = strike
    ? [drawing.d, drawing.f]
    : Array.isArray(drawing)
      ? drawing
      : [drawing, '']
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid} ${grid}">` +
    (stroke
      ? `<path d="${stroke}" fill="none" stroke="black" stroke-width="${strike ? strikeStroke : weight}"` +
        ' stroke-linecap="square" stroke-linejoin="miter"' +
        (strike ? ` stroke-miterlimit="${strikeMiter}"` : '') +
        '/>'
      : '') +
    (solid ? `<path d="${solid}" fill-rule="${strike ? 'nonzero' : 'evenodd'}"/>` : '') +
    '</svg>'
  return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")'
}
const startGuide = box + 'M8 16L10 10L16 8L14 14ZM10 10L14 14'
const frames = {
  '[data-sidebar-right-guide]>span:first-child>svg[viewBox="0 0 16 16"]': startGuide,
  '[data-plugin="@deepseek-ai/dsh-client-ui-sidebar-right"][data-slot="sidebar.right.pane.tab.title"]>svg[viewBox="0 0 16 16"]:not([data-icon])':
    startGuide,
  '[data-sidebar-right-guide-entry="files"] svg[viewBox="0 0 36 36"]': strikeIcon('folder'),
  '[data-sidebar-right-guide-entry="terminal"] svg[viewBox="0 0 36 36"]': strikeIcon('terminal'),
  '[data-sidebar-right-guide-entry="browser"] svg[viewBox="0 0 36 36"]': strikeIcon('browser'),
  '[data-sidebar-right-guide] button span>svg[viewBox="0 0 22 22"]:not([data-icon])':
    'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM17.5 14V21M14 17.5H21',
  // The compact model picker and session group button are both icon-only.
  // Retain the CPU for the model so the group stack stays unambiguous.
  '[data-slot="conversation.input.model"] button[aria-haspopup="menu"]>svg:first-child:not([data-icon],[role="img"],[data-ag-family],:has(image,use,title))':
    'M5 5H19V19H5ZM9 9H15V15H9ZM9 2V5M15 2V5M9 19V22M15 19V22M2 9H5M2 15H5M19 9H22M19 15H22',
  ':is(.ag-local-open,.ag-origins) svg[data-ag-icon="inbox"][aria-hidden="true"]': strikeIcon('history'),
  // indicator-ui already draws VI-00517 as a native 10×10 Stop rectangle
  // at (3,3). Preserve that rect, the progress arc and the continuation icon.
  'button[data-ag-composer-action]:is([aria-label="发送消息"],[aria-label="Send message"]) > svg:has(>path)':
    strikeIcon('send'),
  '[data-dockkit-split-button] > svg': paths['compare-split-outline'],
  '[data-sidebar-right-mode="fullscreen"] > svg': expand,
  '[data-sidebar-right-mode="normal"] > svg': paths['compact-outline']
}

const standard = name => name === 'connectors' || name.startsWith('@deepseek-ai/')
export function iconSheet() {
  const rules = []
  const targets = []
  const masks = new Map()
  function add(selector, drawing, weight) {
    if (!drawing) throw new Error('Missing icon for ' + selector)
    // Regular and medium use the same production stroke where mapped. Emit
    // one data URI for a drawing shared by several native extension points.
    const image = mask(drawing, weight)
    if (!masks.has(image)) masks.set(image, [])
    masks.get(image).push(selector)
    targets.push(selector)
  }
  for (const [name, drawing] of Object.entries(paths)) {
    const glyph = productGlyphs[name] ? strikeIcon(productGlyphs[name]) : drawing
    for (const [weight, size] of [
      ['regular', 1.7],
      ['medium', 2.05]
    ]) {
      add('svg[data-icon="dsw-icon-' + name + '-' + weight + '"]', glyph, size)
    }
  }
  const native = []
  for (const [name, glyph] of Object.entries(nativeGlyphs)) {
    const selector = `svg[data-ag-icon="${name}"][aria-hidden="true"]`
    native.push(selector)
    add(selector, strikeIcon(glyph))
  }
  for (const [name, drawing] of Object.entries(files)) {
    add('svg[viewBox="0 0 28 28"][class*="_icon"][class*="_' + name + '"]', drawing)
  }
  add(
    ':is([data-changed-files], [data-file-tree]) svg[viewBox="0 0 20 20"][aria-hidden="true"]:not([data-icon],[data-ag-icon],:has(image,use,title))',
    files.code
  )
  for (const [selector, drawing] of Object.entries(frames)) add(selector, drawing)

  for (const [image, selectors] of masks) rules.push(selectors.join(',') + '{--ag-glyph:' + image + '}')
  const target = ':is(' + targets.join(',') + ')'
  // Keep the host's box, visibility, hit area and accessible name. Only the
  // ink follows hover, focus, selected, disabled and inverse button text.
  rules.push(
    target +
      '{background-color:currentColor!important;mask:var(--ag-glyph) center/contain no-repeat;forced-color-adjust:preserve-parent-color}' +
      target +
      ' > :not(title,desc){visibility:hidden}' +
      ':where(' +
      native.join(',') +
      ')[width="16"][height="16"]{width:var(--ag-vi-icon,16px);height:var(--ag-vi-icon,16px)}' +
      '@media(forced-colors:active){:is(:disabled,[aria-disabled="true"]) ' +
      target +
      '{color:GrayText!important}}'
  )

  // Scope artwork to DSH package ids. Any third-party row with a matching
  // name in a different package keeps its own icon.
  function sign(select, art, component = false) {
    const edge = component ? 'var(--ag-module-edge,18px)' : '24px'
    rules.push(
      select +
        '{--ag-sign:' +
        mask(art, component ? 1.8 : 2.05) +
        '}' +
        select +
        '>:is(img,svg){display:none}' +
        select +
        '::before{content:"";display:block;width:' +
        edge +
        ';height:' +
        edge +
        ';flex:none;background:var(--ag-vi-ink,var(--ag-ink));mask:var(--ag-sign) center/contain no-repeat;forced-color-adjust:none}' +
        (component
          ? ''
          : select +
            '::after{content:"";position:absolute;right:-1px;bottom:-1px;width:6px;height:6px;background:var(--ag-vi-apps,var(--ag-zone-apps))}')
    )
  }
  for (const [id, art] of Object.entries(components)) {
    const select =
      ':is([data-plugin-detail^="@deepseek-ai/dsh-"] :is([data-plugin-row="include:' +
      id +
      '"],[data-plugin-row="' +
      id +
      '"])>div:first-child,[data-plugin-row-detail^="@deepseek-ai/dsh-"][data-plugin-row-detail$="#' +
      id +
      '"]>[data-window-drag]>div)>span:first-child[aria-hidden="true"]'
    sign(select, art, true)
  }
  for (const [id, art] of Object.entries(connectors)) {
    sign(
      ':is([data-connector="' +
        id +
        '"],[data-connector-page="' +
        id +
        '"]>div:first-child)>span:first-child[aria-hidden="true"]',
      art
    )
  }
  for (const [key, art] of Object.entries({ ...plugins, ...optional, ...connectors })) {
    const names =
      key === 'client-ui-connectors'
        ? ['@deepseek-ai/dsh-' + key, 'connectors']
        : ['agent-loop', 'web-search', 'subagent', 'shell'].includes(key)
          ? [key]
          : ['@deepseek-ai/dsh-' + key]
    for (const name of names) {
      const field = standard(name) ? 'package' : 'item'
      const detail = standard(name) ? 'detail' : 'item-detail'
      const logo = '>span:first-child[aria-hidden="true"]'
      const select =
        ':is([data-plugin-' +
        field +
        '="' +
        name +
        '"]>div:first-child' +
        logo +
        ',[data-plugin-' +
        detail +
        '="' +
        name +
        '"]>[data-window-drag]>div' +
        logo +
        ')'
      sign(select, art)
    }
  }
  // Unsupported masks retain the original icon and native fallback.
  return '@supports (mask: none){\n' + rules.join('\n') + '\n}'
}
