import { h, type FunctionalComponent } from 'vue'
import { icon, iconGrid, iconMiter } from '../../assets/icons.ts'

// The Vue screens' names for drawings of the suite (assets/icons.json). Each
// path carries its own line weight, so a surrounding style cannot change it.
function glyph(name: string): FunctionalComponent<{ size?: number }> {
  const art = icon(name)
  const Icon: FunctionalComponent<{ size?: number }> = ({ size = 16 }, { attrs }) =>
    h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: `0 0 ${iconGrid} ${iconGrid}`,
        fill: 'none',
        'stroke-linejoin': 'miter',
        'stroke-linecap': 'square',
        'aria-hidden': 'true',
        focusable: 'false',
        'data-ag-glyph': name,
        ...attrs
      },
      [
        art.d &&
          h('path', {
            d: art.d,
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': art.stroke,
            'stroke-miterlimit': iconMiter
          }),
        art.f && h('path', { d: art.f, fill: 'currentColor', stroke: 'none' })
      ]
    )
  Icon.props = ['size']
  Icon.inheritAttrs = false
  return Icon
}
export const BookOpen = glyph('memory')
export const Crosshair = glyph('follow')
export const Follow = Crosshair
export const Region = glyph('region')
export const Grid2X2 = glyph('snap')
export const Route = glyph('near')
export const List = glyph('list')
export const Map = glyph('overview')
export const Maximize = glyph('fit')
export const Minus = glyph('minus')
export const Network = glyph('graph')
export const Plus = glyph('add')
export const Scan = glyph('frame')
export const Search = glyph('search')
export const Spline = glyph('curve')
export const X = glyph('close')
export const ArrowRight = glyph('arrow')
export const Check = glyph('check')
export const CopyPlus = glyph('duplicate')
export const GitFork = glyph('fork')
export const Library = glyph('library')
export const PanelRight = glyph('inspector')
export const Redo2 = glyph('redo')
export const RotateCw = glyph('retry')
export const Trash2 = glyph('trash')
export const Undo2 = glyph('undo')
export const FileUp = glyph('file-up')
export const Globe = glyph('globe')
export const MessagesSquare = glyph('chat')
export const Pencil = glyph('edit')
export const ChevronLeft = glyph('back')
export const ChevronRight = glyph('right')
export const Square = glyph('stop')

// Login, profile and task history use the same outlines as the canvas.
export const Activity = glyph('activity')
export const ArrowDown = glyph('arrow-down')
export const ArrowUp = glyph('send')
export const ArrowUpRight = glyph('arrow-up-right')
export const BookmarkPlus = glyph('bookmark-add')
export const ChevronDown = glyph('down')
export const Alert = glyph('alert')
export const Warning = glyph('warning')
export const ErrorOctagon = glyph('error')
export const Clock = glyph('schedule')
export const Copy = glyph('copy')
export const Cpu = glyph('cpu')
export const Download = glyph('download')
export const Ellipsis = glyph('more')
export const ExternalLink = glyph('link')
export const FileCheck2 = glyph('review')
export const FileText = glyph('file')
export const FolderOpen = glyph('folder')
export const FolderPlus = glyph('folder-add')
export const HardDrive = glyph('drive')
export const Layers = glyph('models')
export const ListTree = glyph('outline')
export const Spinner = glyph('loading')
export const LogOut = glyph('exit')
export const MessageSquare = glyph('message')
export const Monitor = glyph('display')
export const Moon = glyph('dark')
export const PanelLeft = glyph('panes')
export const Paperclip = glyph('attach')
export const Settings2 = glyph('options')
export const ShieldAlert = glyph('shield-alert')
export const ShieldCheck = glyph('shield')
export const Sun = glyph('light')
export const Workflow = glyph('workflow')
export const WindowFrame = glyph('window')
export const RefreshCw = RotateCw
