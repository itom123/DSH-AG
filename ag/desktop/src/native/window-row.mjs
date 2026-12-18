import { tr } from '../i18n.ts'
// Native overlay seat; no replacement Plugins, Connectors or chat renderer.
export function windowRow(ctx, React, api) {
  if (!api?.windowPreference) return
  const { createElement: h, useEffect, useState } = React
  function Controls() {
    const [mode, setMode] = useState(''),
      [busy, setBusy] = useState(false),
      [failed, setFailed] = useState(false)
    const [notice, setNotice] = useState({})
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
    useEffect(() => {
      let active = true
      api
        .windowPreference()
        .then(value => {
          if (active) setMode(value)
        })
        .catch(() => {
          if (active) setFailed(true)
        })
      return () => {
        active = false
      }
    }, [])
    async function perform(operation, value) {
      if (busy) return
      setBusy(true)
      setFailed(false)
      try {
        if (operation === 'preference') setMode(await api.windowPreference(value))
        else await api.windowAction(value)
      } catch {
        setFailed(true)
      } finally {
        setBusy(false)
      }
    }
    const zh = document.documentElement.dataset.agLocale === 'zh'
    const label = zh ? '关闭窗口时' : 'When closing the window'
    return h(
      'div',
      { className: 'ag-window-tools', role: 'group', 'aria-label': 'AG_>' },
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
        h(
          'button',
          { type: 'button', disabled: busy, onClick: () => perform('action', 'restore') },
          busy ? tr('恢复插件并重新打开工作台') : tr('恢复插件')
        ),
      api.employee === true &&
        h(
          'button',
          { type: 'button', disabled: busy, onClick: () => perform('action', 'device') },
          zh ? '设备与额度' : 'Device and quota'
        ),
      api.employee === true &&
        h(
          'button',
          { type: 'button', disabled: busy, onClick: () => perform('action', 'lock') },
          zh ? '锁定' : 'Lock'
        ),
      h(
        'label',
        { className: 'ag-window-preference', title: label },
        h(
          'svg',
          {
            viewBox: '0 0 24 24',
            width: 18,
            height: 18,
            'aria-hidden': true,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.7
          },
          h('rect', { x: 3, y: 4, width: 18, height: 16 }),
          h('path', { d: 'M3 9h18m-7-3h3M9 16h6' })
        ),
        h(
          'select',
          {
            value: mode,
            disabled: busy || !mode,
            'aria-label': label,
            onChange: event => {
              const value = event.target.value
              event.target.value = mode
              void perform('preference', value)
            }
          },
          h('option', { value: '', disabled: true }, label),
          h('option', { value: 'ask' }, zh ? '每次询问' : 'Ask every time'),
          h(
            'option',
            { value: 'background' },
            api.platform === 'darwin'
              ? zh
                ? '在后台继续运行'
                : 'Keep running in the background'
              : zh
                ? '最小化到托盘'
                : 'Minimize to tray'
          ),
          h('option', { value: 'quit' }, zh ? '退出 AG_>' : 'Quit AG_>')
        )
      ),
      failed &&
        h(
          'button',
          { type: 'button', role: 'alert', onClick: () => perform('preference') },
          zh ? '窗口设置不可用，请重试' : 'Window setting unavailable. Retry'
        )
    )
  }
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register({ name: 'shell.overlay', id: 'ag-window-tools' }, Controls)
  )
}
