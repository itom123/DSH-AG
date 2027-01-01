import { tr } from '../i18n.ts'

/** Settings → General: what closing the window does. Both editions keep the choice in the main process. */
export function installClosePreference(ctx, React, api, { Menu, IconChevronDownOutlineRegular: Chevron }) {
  if (!api?.windowPreference) return
  const { createElement: h, useEffect, useState } = React
  function ClosePreference() {
    const [mode, setMode] = useState('')
    const [open, setOpen] = useState(false)
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)
    // Without a value this reads the saved choice.
    async function apply(value) {
      setOpen(false)
      setBusy(true)
      setFailed(false)
      try {
        setMode(await api.windowPreference(value))
      } catch {
        setFailed(true)
      } finally {
        setBusy(false)
      }
    }
    useEffect(() => void apply(), [])
    const items = [
      { id: 'ask', label: tr('每次询问') },
      { id: 'background', label: api.platform === 'darwin' ? tr('在后台继续运行') : tr('最小化到托盘') },
      { id: 'quit', label: tr('退出 AG_>') }
    ]
    return (
      <div className="ag-setting-row">
        <span id="ag-close-window">{tr('关闭窗口时')}</span>
        {failed ? (
          <button type="button" role="alert" disabled={busy} onClick={() => apply()}>
            {tr('窗口设置不可用，请重试')}
          </button>
        ) : (
          <Menu
            open={open}
            onClose={() => setOpen(false)}
            items={items}
            selectedId={mode}
            onSelect={apply}
            align="end"
            portal
            anchor={
              <button
                type="button"
                aria-labelledby="ag-close-window ag-close-window-value"
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={busy || !mode}
                onClick={() => setOpen(value => !value)}
              >
                <span id="ag-close-window-value">{items.find(item => item.id === mode)?.label ?? '…'}</span>
                <Chevron aria-hidden="true" />
              </button>
            }
          />
        )}
      </div>
    )
  }
  ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register({ name: 'settings.general.item', id: 'ag-close-window', order: 90 }, ClosePreference)
  )
}
