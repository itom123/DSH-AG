import { tr } from '../i18n.ts'
import type { Turn, WorkflowTrace } from '../shared.ts'

export const phases: Record<Turn['phase'], string> = {
  get starting() {
    return tr('启动本地引擎')
  },
  get thinking() {
    return tr('处理任务')
  },
  get drafting() {
    return tr('准备文件')
  },
  get responding() {
    return tr('生成答复')
  },
  get done() {
    return tr('已完成')
  },
  get stopped() {
    return tr('已停止')
  },
  get failed() {
    return tr('未完成')
  }
}

export const stageStates: Record<WorkflowTrace['stages'][number]['state'], string> = {
  get waiting() {
    return tr('等待')
  },
  get active() {
    return tr('进行中')
  },
  get done() {
    return tr('已完成')
  },
  get failed() {
    return tr('未完成')
  },
  get stopped() {
    return tr('已停止')
  },
  get skipped() {
    return tr('已跳过')
  }
}
