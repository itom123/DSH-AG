import { tr } from '../i18n.ts'
// Native overlay seat; no replacement Plugins, Connectors or chat renderer.
export function windowRow(ctx, React, api) {
  if (!api?.windowPreference) return
  const { createElement: h, useEffect, useRef, useState } = React
  function Controls() {
    const [mode, setMode] = useState(''),
      [busy, setBusy] = useState(false),
      [failed, setFailed] = useState(false)
    const [notice, setNotice] = useState({})
    const [open, setOpen] = useState(false)
    const trigger = useRef(null)
    const menu = useRef(null)
    const choices = [
      { value: 'ask', label: tr('每次询问') },
      {
        value: 'background',
        label: api.platform === 'darwin' ? tr('在后台继续运行') : tr('最小化到托盘')
      },
      { value: 'quit', label: tr('退出 AG_>') }
    ]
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
      if (!open) return
      const dismiss = event => {
        if (!menu.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false)
      }
      const escape = event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          setOpen(false)
          queueMicrotask(() => trigger.current?.focus())
        }
      }
      document.addEventListener('pointerdown', dismiss)
      document.addEventListener('keydown', escape)
      return () => {
        document.removeEventListener('pointerdown', dismiss)
        document.removeEventListener('keydown', escape)
      }
    }, [open])
    useEffect(() => {
      if (!open) return
      const current = menu.current?.querySelector('[aria-current="true"]')
      current?.focus()
    }, [open])
    function moveFocus(event) {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const items = [...menu.current.querySelectorAll('[role="menuitem"]')]
      const current = items.indexOf(document.activeElement)
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    }
    async function choose(value) {
      setOpen(false)
      await perform('preference', value)
      queueMicrotask(() => trigger.current?.focus())
    }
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
    const label = tr('关闭窗口时')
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
          tr('设备与额度')
        ),
      api.employee === true &&
        h('button', { type: 'button', disabled: busy, onClick: () => perform('action', 'lock') }, tr('锁定')),
      h(
        'div',
        { className: 'ag-window-preference' },
        h(
          'button',
          {
            ref: trigger,
            type: 'button',
            className: 'ag-window-preference-trigger',
            disabled: busy || !mode,
            'aria-label': label,
            'aria-haspopup': 'menu',
            'aria-expanded': open,
            title: label,
            onClick: () => setOpen(value => !value),
            onKeyDown: event => {
              if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setOpen(true)
              }
            }
          },
          h(
            'svg',
            {
              viewBox: '0 0 24 24',
              width: 16,
              height: 16,
              'aria-hidden': true,
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.7
            },
            h('rect', { x: 3, y: 4, width: 18, height: 16 }),
            h('path', { d: 'M3 9h18m-7-3h3M9 16h6' })
          )
        ),
        open &&
          h(
            'div',
            {
              ref: menu,
              className: 'ag-window-preference-menu',
              role: 'menu',
              'aria-label': label,
              tabIndex: -1,
              onKeyDown: event => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setOpen(false)
                  queueMicrotask(() => trigger.current?.focus())
                } else if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  const item = event.target.closest('[role="menuitem"]')
                  if (item) void choose(item.dataset.value)
                } else moveFocus(event)
              }
            },
            choices.map(choice =>
              h(
                'button',
                {
                  key: choice.value,
                  type: 'button',
                  role: 'menuitem',
                  tabIndex: 0,
                  'aria-current': mode === choice.value ? 'true' : undefined,
                  'data-value': choice.value,
                  onClick: () => void choose(choice.value)
                },
                h(
                  'span',
                  { className: 'ag-window-preference-check', 'aria-hidden': true },
                  mode === choice.value ? '✓' : ''
                ),
                h('span', null, choice.label)
              )
            )
          )
      ),
      failed &&
        h(
          'button',
          { type: 'button', role: 'alert', onClick: () => perform('preference') },
          tr('窗口设置不可用，请重试')
        )
    )
  }
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register({ name: 'shell.overlay', id: 'ag-window-tools' }, Controls)
  )
}
