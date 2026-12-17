import { englishUI, tr } from './i18n.ts'
import type { Effort } from './shared.ts'
export function effortName(level?: Effort) {
  switch (level) {
    case 'off':
      return englishUI() ? tr('已关闭') : tr('关闭')
    case 'minimal':
      return tr('最低')
    case 'low':
      return tr('低')
    case 'medium':
      return tr('中')
    case 'high':
      return tr('高')
    case 'xhigh':
      return tr('超高')
    case 'max':
      return tr('最高')
    default:
      return tr('服务默认')
  }
}
