import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { desktopFixture, until } from './desktop-fixture.mjs'

export async function deviceDesktop(
  { site, temp, call },
  { user, userToken, mixed, claude, gpt, assign, list }
) {
  const fixture = await desktopFixture({ site, temp })
  const { close, product, snap, btn } = fixture
  let app, tab
  const launch = async () => {
    await fixture.launch()
    app = fixture.app
    tab = fixture.tab
  }
  const authorize = async () => {
    await tab.getByRole('button', { name: '用 AG 账户登录', exact: true }).click()
    const q = await until('pair', () =>
      app.evaluate(({ app }) => {
        const q = app.authorization
        delete app.authorization
        return q
      })
    )
    assert.ok(q.client_id === 'ag-desktop' && q.wallets === '1' && q.code_challenge_method === 'S256')
    assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/ag\/callback$/)
    const result = await call(
      '/desktop/authorize',
      {
        expected_user_id: user.id,
        group_id: mixed.id,
        wallet_ids: [claude.id, gpt.id],
        redirect_uri: q.redirect_uri,
        code_challenge: q.code_challenge,
        code_challenge_method: q.code_challenge_method
      },
      userToken
    )
    assert.ok(result.code)
    const url = new URL(q.redirect_uri)
    url.search = new URLSearchParams({ state: q.state, code: result.code })
    const r = await fetch(url, { redirect: 'error' })
    assert.ok(r.ok)
  }
  const profile = async () => {
    await until(
      'workspace',
      () =>
        product(() => {
          return (
            !!document.querySelector('.ag-account') &&
            !!document.querySelector('[data-composer-input]') &&
            document.visibilityState === 'visible'
          )
        }),
      65000
    )
    await wait(800)
    await product(() => document.querySelector('.ag-account').click())
    await until('settings', () => product(() => !!document.querySelector('.ag-account-pages')))
    await btn('设备与密钥')
    await until('keys', () => product(() => !!document.querySelector('.ag-dev-keys input')))
    return product(() => {
      const [id, note] = document.querySelectorAll('.ag-identifiers input')
      const panel = document.querySelector('.ag-device')
      return {
        id: id.value,
        note: note.value,
        managed: panel.innerText.includes('主管分配'),
        checked: [...panel.querySelectorAll('.ag-dev-keys input')].map(c => c.checked),
        names: ['Studio composite', 'Studio anthropic', 'Studio openai'].every(n =>
          panel.innerText.includes(n)
        ),
        fit:
          [panel, panel.querySelector('.ag-device-list'), id, note].every(
            e => e.scrollWidth <= e.clientWidth + 1
          ) &&
          id.offsetWidth === note.offsetWidth &&
          id.offsetHeight === note.offsetHeight,
        geometry: [
          panel.clientWidth,
          panel.scrollWidth,
          id.offsetWidth,
          id.clientWidth,
          id.scrollWidth,
          id.offsetTop === note.offsetTop
        ]
      }
    })
  }
  const save = async () => {
    await btn('保存更改')
    await until('saved', () =>
      product(() => document.querySelector('.ag-origin')?.innerText.includes('已同步'))
    )
  }
  try {
    await launch()
    await authorize()
    const code = tab.getByRole('textbox', { name: '设备代号' })
    await code.waitFor()
    const id = await code.inputValue()
    assert.ok(
      /^[0-9a-f]{32}$/.test(id) &&
        (await list()).devices.some(row => row.device_id === id && !row.key_ids.length)
    )
    assert.ok(
      await tab
        .getByRole('alert')
        .first()
        .innerText()
        .then(v => v.includes('主管'))
    )
    const widths = []
    const normal = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].getContentSize()
    )
    for (const [w, h] of [[681, 550], [762, 640], normal]) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [w, h]
      )
      await wait(350)
      const dimensions = await code.evaluate(e => {
        const field = e.parentElement
        const btn = field.querySelector('button')
        const box = field.getBoundingClientRect()
        const outer = document.querySelector('.entry-body')
        return {
          width: innerWidth,
          fit:
            e.scrollWidth <= e.clientWidth + 1 &&
            outer.scrollWidth <= outer.clientWidth + 1 &&
            field.scrollWidth <= field.clientWidth + 1 &&
            box.right <= innerWidth,
          sameHeight: e.offsetHeight === btn.offsetHeight,
          readonly: e.readOnly
        }
      })
      widths.push(dimensions)
      assert.ok(
        dimensions.fit && dimensions.sameHeight && dimensions.readonly,
        'Waiting code overflow at ' + w
      )
    }
    await snap('device-waiting', false)
    // Exercise both outcomes without touching the operating system clipboard.
    const result = await tab.evaluate(async () => {
      const node = document.querySelector('#installation-id'),
        btn = node.nextElementSibling
      const feedback = document.querySelector('.installation-code [role=status]')
      const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      let correct = false,
        deny = false
      try {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async text => {
              if (deny) throw Error('disabled in this profile')
              correct = text === node.value
            }
          }
        })
        btn.click()
        await new Promise(resolve => setTimeout(resolve, 80))
        const copied = correct && feedback.innerText === '已复制'
        deny = true
        btn.click()
        await new Promise(resolve => setTimeout(resolve, 80))
        return {
          copied,
          manual:
            feedback.innerText.includes('手动复制') && node.selectionStart === 0 && node.selectionEnd === 32
        }
      } finally {
        if (original) Object.defineProperty(navigator, 'clipboard', original)
        else delete navigator.clipboard
      }
    })
    assert.ok(result.copied && result.manual)

    const device = { id }
    await assign(device, true)
    await authorize()
    await tab.getByRole('button', { name: '选择本地文件夹', exact: true }).click()
    const initial = await profile()
    console.log('Managed profile', { ...initial, id: initial.id === id, note: initial.note === '' })
    assert.ok(initial.managed && initial.names && initial.fit && !initial.note && initial.id === id)
    assert.deepEqual(initial.checked, [true, true, true])
    await product(() => {
      const input = document.querySelector('.ag-identifiers input:not([readonly])')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
        input,
        '研究室 · 编辑工作站'
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelectorAll('.ag-dev-keys input')[1].click()
    })
    await save()
    const row = (await list()).devices.find(d => d.device_id === id)
    assert.ok(row.note === '研究室 · 编辑工作站' && row.key_ids.length === 3)
    await snap('device-supervised', true)
    const first = await app.evaluate(({ app }) => app.deviceChecks)
    assert.ok(first.blocked === 0 && first.paired === 2 && first.updated === 1)
    await close()
    await launch()
    const restored = await profile()
    assert.ok(restored.id === id && restored.note === row.note && restored.managed && restored.names)
    assert.deepEqual(restored.checked, [true, false, true])
    await product(() => document.querySelectorAll('.ag-dev-keys input')[1].click())
    await save()
    await btn('账户与用量')
    await until('logout', () =>
      product(() =>
        [...document.querySelectorAll('.ag-settings button')].some(n => n.innerText.trim() === '退出 AG')
      )
    )
    await btn('退出 AG')
    await btn('确认退出并撤销')
    await until('revocation', () => app.evaluate(({ app }) => app.deviceChecks.revoked === 1))
    await tab.getByRole('button', { name: '用 AG 账户登录', exact: true }).waitFor()
    const second = await app.evaluate(({ app }) => app.deviceChecks)
    assert.ok(!second.blocked && !second.paired && second.updated === 1)
    await assign(device, false)
    assert.ok((await list()).devices.some(d => d.device_id === id && !d.key_ids.length))
    console.log('Managed Electron pending, consent, native profile, restore and logout verified')
    return {
      pending: true,
      codeMatched: true,
      waitingLayout: widths,
      copy: result,
      sameColumn: initial.geometry[5],
      managedGroups: initial.checked.length,
      noteInAdmin: true,
      restoredWithoutPairing: true,
      pausedAfterRestart: true,
      resumed: true,
      revoked: true,
      removed: true,
      modelCalls: 0
    }
  } finally {
    await close()
  }
}
