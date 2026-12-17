import { h, type FunctionalComponent } from 'vue'
import { strikeGrid, strikeIcon, strikeMiter, strikeStroke } from '../../assets/strike.ts'

// The Vue host and isolated studio roots share this renderer. Keep the outer
// coordinate system and caller attributes. Scale the artwork exactly once,
// including its stroke. A solid detail must never acquire an outline.
function sign(art: string | ReturnType<typeof strikeIcon>): FunctionalComponent<{ size?: number }> {
  const Icon: FunctionalComponent<{ size?: number }> = ({ size = strikeGrid }, { attrs }) =>
    h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.8,
        'stroke-linejoin': 'miter',
        'stroke-linecap': 'square',
        'aria-hidden': 'true',
        focusable: 'false',
        ...attrs
      },
      typeof art === 'string'
        ? [h('path', { d: art })]
        : [
            h(
              'g',
              {
                'data-ag-vi': art.id,
                transform: 'scale(' + 24 / strikeGrid + ')',
                'stroke-width': strikeStroke,
                'stroke-miterlimit': strikeMiter
              },
              [
                art.d && h('path', { d: art.d, fill: 'none' }),
                art.f && h('path', { d: art.f, fill: 'currentColor', stroke: 'none' })
              ]
            )
          ]
    )
  Icon.props = ['size']
  Icon.inheritAttrs = false
  return Icon
}
const strike = (name: string) => sign(strikeIcon(name))
export const BookOpen = strike('memory')
export const Crosshair = strike('follow')
export const Follow = Crosshair
export const Region = strike('region')
export const Grid2X2 = strike('snap')
export const Route = strike('near')
export const List = strike('list')
export const Map = strike('overview')
export const Maximize = strike('fit')
export const Minus = sign('M4 12H20')
export const Network = strike('graph')
export const Plus = strike('add')
export const Scan = strike('frame')
export const Search = strike('search')
export const Spline = strike('curve')
export const X = strike('close')
export const ArrowRight = strike('arrow')
export const Check = strike('check')
export const CopyPlus = strike('duplicate')
export const GitFork = sign('M3 3H8V8H3ZM16 3H21V8H16ZM9 16H15V22H9ZM6 8V12H18V8M12 12V16')
export const Library = sign('M3 3V21M8 3V21M13 3L21 21')
export const PanelRight = strike('inspector')
export const Redo2 = strike('redo')
export const RotateCw = strike('retry')
export const Trash2 = strike('trash')
export const Undo2 = strike('undo')
export const FileUp = sign('M4 2H14L20 8V22H4ZM14 2V8H20M12 18V11M8 15L12 11L16 15')
export const Globe = sign('M2 8L8 2H16L22 8V16L16 22H8L2 16ZM11 3L8 10V14L11 21M13 3L16 10V14L13 21M3 12H21')
export const MessagesSquare = strike('chat')
export const Pencil = sign('M3 21L4 15L17 2L22 7L9 20ZM14 5L19 10M15 21H21')
export const ChevronLeft = strike('back')
export const ChevronRight = strike('right')
export const Square = strike('stop')

// Login, profile and task history use the same outlines as the canvas.
export const Activity = sign('M2 12H7L10 4L14 20L17 12H22')
export const ArrowDown = sign('M12 3V21M5 14L12 21L19 14')
export const ArrowUp = strike('send')
export const ArrowUpRight = sign('M5 19L19 5M6 5H19V18')
export const BookmarkPlus = sign('M5 21V3H19V21L12 17ZM12 7V13M9 10H15')
export const ChevronDown = strike('down')
export const Alert = sign('M3 3H21V21H3ZM12 7V13M12 16V17')
export const Warning = strike('warning')
export const ErrorOctagon = strike('error')
export const Clock = strike('schedule')
export const Copy = strike('copy')
export const Cpu = sign(
  'M5 5H19V19H5ZM9 9H15V15H9ZM9 2V5M15 2V5M9 19V22M15 19V22M2 9H5M2 15H5M19 9H22M19 15H22'
)
export const Download = strike('download')
export const Ellipsis = strike('more')
export const ExternalLink = strike('link')
export const FileCheck2 = strike('review')
export const FileText = strike('file')
export const FolderOpen = strike('folder')
export const FolderPlus = sign('M2 5H9L12 8H22V20H2ZM12 11V17M9 14H15')
export const HardDrive = sign('M2 13L6 5H18L22 13V20H2ZM2 13H22M6 16V17M10 16V17')
export const Layers = strike('models')
export const ListTree = sign('M4 3V18H9M4 8H9M13 8H21M13 18H21')
export const Spinner = sign('M21 12V8L16 3H8L3 8V16L8 21H14')
export const LogOut = strike('exit')
export const MessageSquare = sign('M3 3H21V17H10L4 21V17H3Z')
export const Monitor = sign('M2 3H22V17H2ZM12 17V21M8 21H16')
export const Moon = sign('M11 3H8L3 8V16L8 21H16L21 16V14H15L10 9V4Z')
export const PanelLeft = strike('panes')
export const Paperclip = strike('attach')
export const Settings2 = strike('options')
export const ShieldAlert = sign('M3 5L12 2L21 5V15L12 22L3 15ZM12 7V12M12 15V16')
export const ShieldCheck = sign('M3 5L12 2L21 5V15L12 22L3 15ZM8 11L11 14L16 9')
export const Sun = sign(
  'M8 8H16V16H8ZM12 1V4M12 20V23M1 12H4M20 12H23M4 4L6 6M18 18L20 20M4 20L6 18M18 6L20 4'
)
export const Workflow = sign('M2 2H9V9H2ZM15 15H22V22H15ZM6 9V19H15M12 5H19V11M16 8L19 11L22 8')
export const RefreshCw = RotateCw
