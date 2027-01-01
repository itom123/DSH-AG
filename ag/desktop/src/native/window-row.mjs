import { tr } from '../i18n.ts'

/**
 * What the window row carries beside the system buttons: the Employee session
 * actions and the notices that affect the whole window. Preferences belong in
 * Settings (close-preference.jsx), so for most people this is empty.
 */
export function windowRow(ctx, React, api) {
  if (!api?.windowAction) return
  const { createElement: h, useEffect, useRef, useState } = React
  function Controls() {
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)
    const [notice, setNotice] = useState({})
    const tools = useRef(null)
    // DSH's headers end before these. Nothing here takes no room.
    useEffect(() => {
      const { style } = document.documentElement
      const watch = new ResizeObserver(() => {
        const width = Math.ceil(tools.current?.offsetWidth ?? 0)
        style.setProperty('--ag-window-tools', (width && width + 8) + 'px')
      })
      watch.observe(tools.current)
      return () => {
        watch.disconnect()
        style.removeProperty('--ag-window-tools')
      }
    }, [])
    useEffect(() => {
      const sync = () =>
        setNotice({
          safe: document.documentElement.hasAttribute('data-ag-safe'),
          plugins: Number(document.documentElement.dataset.agFailedPlugins || 0),
          offline: !navigator.onLine
        })
      sync()
      for (const event of ['ag-workbench-chrome', 'online', 'offline']) window.addEventListener(event, sync)
      return () => {
        for (const event of ['ag-workbench-chrome', 'online', 'offline'])
          window.removeEventListener(event, sync)
      }
    }, [])
    async function act(value) {
      if (busy) return
      setBusy(true)
      setFailed(false)
      try {
        await api.windowAction(value)
      } catch {
        setFailed(true)
      } finally {
        setBusy(false)
      }
    }
    const action = (value, label) =>
      h('button', { type: 'button', disabled: busy, onClick: () => act(value) }, label)
    return h(
      'div',
      { ref: tools, className: 'ag-window-tools', role: 'group', 'aria-label': 'AG_>' },
      failed && h('span', { role: 'alert' }, tr('操作未完成，请重试。')),
      notice.offline && h('span', { role: 'status' }, tr('离线')),
      notice.plugins > 0 &&
        h(
          'span',
          {
            role: 'status',
            title: tr('这些插件启动时出错，本次没有运行。可在工作台“插件”页更新、关闭或移除。')
          },
          tr('未能启动的插件：') + notice.plugins
        ),
      notice.safe &&
        api.employee !== true &&
        action('restore', busy ? tr('恢复插件并重新打开工作台') : tr('恢复插件')),
      api.employee === true && action('device', tr('设备与额度')),
      api.employee === true && action('lock', tr('锁定'))
    )
  }
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register({ name: 'shell.overlay', id: 'ag-window-tools' }, Controls)
  )
}
