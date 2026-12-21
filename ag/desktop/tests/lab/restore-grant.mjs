// Re-open the same DSH storage under a narrower *server* authorization.
// Account and model responses are isolated loopback fixtures. Only the
// history case sends a message, after an explicit confirmation and click.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { grant } from '../fixture.ts'

async function seedDraft({ app, tab, product }) {
  // This is the real DSH editor. DSH owns the draft. Our plugin must
  // not create a second cache for it or write the draft to a QA report.
  await product(() => document.querySelector('[contenteditable=true][role=textbox]').focus())
  await app.evaluate(async ({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(
      '保留这段未发送的补充说明。'
    )
  )
  await tab.waitForTimeout(620)
  assert.ok(
    await product(() => document.querySelector('[role=textbox]')?.textContent.includes('未发送的补充说明'))
  )
}

export async function recoverGroup({
  app,
  tab,
  capture,
  output,
  packaged,
  product,
  fixture,
  requests,
  retire,
  read
}) {
  const until = async (name, fn, ms = 13500) => {
    const start = Date.now()
    while (Date.now() - start < ms) {
      if (await fn()) return
      await tab.waitForTimeout(125)
    }
    throw Error('Group recovery: ' + name)
  }
  const btn = name => tab.getByRole('button', { name, exact: true }).first()
  const before = requests.length
  const label = () =>
    product(() => document.querySelector('[aria-label="本次会话分组"] .ag-cut')?.textContent)
  const open = async () => {
    await product(() => document.querySelector('[aria-label="本次会话分组"]').click())
    await until('native selector', () =>
      product(() => !!document.querySelector('.ag-group-popover .ag-primary:enabled'))
    )
    return product(() => {
      const root = document.querySelector('.ag-group-popover')
      const [group, model] = root.querySelectorAll('select')
      return {
        groups: group.options.length,
        id: group.value,
        models: model.options.length,
        selected: model.value,
        warn: !!root.querySelector('[role=note]')?.textContent.includes('应用前不会切换'),
        fits: root.scrollWidth <= root.clientWidth && root.getBoundingClientRect().bottom <= innerHeight
      }
    })
  }
  const close = async () => {
    await product(() => document.querySelector('.ag-group-popover [aria-label="关闭"]').click())
    await until('close', () => product(() => !document.querySelector('.ag-group-popover')))
  }
  console.log('Checking group recovery', packaged ? 'blank ASAR' : 'prior conversation')
  assert.equal(fixture.group_id, 1)
  assert.ok(!fixture.wallets)
  Object.assign(fixture, grant(100, 81), { group_id: 21, group_name: '专属 GPT', group_platform: 'openai' })
  await btn('用 AG 账户登录').click()
  await until(
    'workspace picker',
    async () =>
      (await btn('选择本地文件夹').isVisible()) ||
      (!packaged && (await btn('工作台').isVisible())) ||
      (await read()).views === 1,
    29000
  )
  if (await btn('选择本地文件夹').isVisible()) await btn('选择本地文件夹').click()
  if (!packaged) await btn('工作台').click()
  await until(
    'isolated workspace',
    async () => {
      const x = await read()
      return x.shown && x.brand && x.workspace && x.isolated
    },
    68000
  )
  await until('composer', () =>
    product(
      () =>
        !!document.querySelector('[aria-label="本次会话分组"]') &&
        !!document.querySelector('[data-composer-input]')
    )
  )
  const snapshot = await product(async () => {
    const p = (await window.__AG_PRODUCT__.profile()).result
    return [p.defaultGroup, p.groups.length, p.selected, Object.keys(p.catalogs), p.model]
  })
  assert.deepEqual(snapshot, [21, 1, 21, ['21'], 'gpt-only'])
  const expected = { groups: 1, id: '21', models: 1, selected: 'gpt-only', warn: !packaged, fits: true }
  let report,
    explicitSend = -1
  if (packaged) {
    await until(
      'blank composer default',
      async () =>
        (await label()) === '专属 GPT' && (await product(() => document.body.innerText.includes('gpt-only')))
    )
    await tab.waitForTimeout(450)
    await capture('group-blank')
    assert.deepEqual(await open(), expected)
    await close()
    report = { blank: true, packaged, adopted: true }
  } else {
    const history = () =>
      product(
        () =>
          document.body.innerText.includes('PlainNativeAnswer') &&
          document.body.innerText.includes('SavedNativeResult')
      )
    if (!(await history())) {
      await until('existing thread in sidebar', () =>
        product(() => {
          const t = [...document.querySelectorAll('span,button,div')].find(
            e =>
              e.childElementCount === 0 &&
              e.textContent.trim() === 'CSV reference' &&
              e.getBoundingClientRect().width > 0
          )
          t?.click()
          return !!t
        })
      )
    }
    await until('original history', history)
    await until('manual selection required', async () => (await label()) === '重选分组')
    const draft = () =>
      product(() => document.querySelector('[role=textbox]')?.textContent.includes('未发送的补充说明'))
    const refused = async name => {
      const locked = await product(() => {
        const editor = document.querySelector('[role=textbox]')
        const send = document.querySelector('button[aria-label="发送消息"]')
        return {
          readonly: !editor.isContentEditable,
          enabled: !!send && !send.disabled,
          canSelect: !!document.querySelector('[aria-label="本次会话分组"]:enabled')
        }
      })
      console.log('Native locked composer', locked)
      assert.deepEqual(locked, { readonly: true, enabled: false, canSelect: true })
      await capture(name)
      await product(() => {
        document.querySelector('[role=textbox]').focus()
        document.querySelector('button[aria-label="发送消息"]')?.click()
      })
      await app.evaluate(({ BrowserWindow }) => {
        const editor = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
        for (const modifiers of [[], ['control'], ['meta']])
          for (const type of ['keyDown', 'char', 'keyUp'])
            editor.sendInputEvent({ type, keyCode: 'Enter', modifiers })
      })
      await tab.waitForTimeout(620)
      assert.ok(
        await product(
          () =>
            !document.body.innerText.includes('NO_ADAPTER') && !document.body.innerText.includes('处理失败')
        )
      )

      assert.ok(await history())
    }
    await tab.waitForTimeout(375)
    await refused('group-required')
    assert.equal(await label(), '重选分组')
    assert.deepEqual(await open(), expected)
    await capture('group-proposal')
    await close()
    assert.equal(await label(), '重选分组')
    assert.deepEqual(await open(), expected)
    const accept = async () => {
      await product(() => document.querySelector('.ag-group-popover .ag-primary').click())
      await until(
        'explicitly accepted',
        async () =>
          (await label()) === '专属 GPT' &&
          (await product(
            () =>
              !document.querySelector('.ag-group-popover') &&
              !!document.querySelector('[contenteditable=true][role=textbox]')
          ))
      )
      await tab.waitForTimeout(390)
      assert.ok(await history())
    }
    await accept()
    await seedDraft({ app, tab, product })
    await capture('group-confirmed')
    assert.deepEqual(await open(), { ...expected, warn: false })
    retire()
    await product(() => document.querySelector('.ag-group-popover .ag-controls button:first-child').click())
    await until('retired model', () =>
      product(
        () =>
          document.querySelector('.ag-group-popover select:last-of-type') &&
          document.querySelectorAll('.ag-group-popover select')[1].value === 'gpt-alternate' &&
          document.querySelector('.ag-group-popover .ag-primary:enabled') !== null
      )
    )
    await close()
    await until('manual model replacement', async () => (await label()) === '重选模型')
    await refused('group-retired')
    assert.ok(await draft())
    assert.deepEqual(await open(), { ...expected, selected: 'gpt-alternate' })
    await accept()
    assert.ok(await draft())
    assert.ok(
      await product(
        () =>
          !!document.querySelector('button[aria-label="发送消息"]:enabled') &&
          document.body.innerText.includes('gpt-alternate')
      )
    )
    await capture('group-restored')
    assert.equal(requests.slice(before).filter(p => p.endsWith('/chat/completions')).length, 0)
    explicitSend = requests.length
    await product(() => document.querySelector('button[aria-label="发送消息"]:enabled').click())
    await until('confirmed model answered with prior context', () =>
      product(() => document.body.innerText.includes('ConfirmedNewRoute'))
    )
    await tab.waitForTimeout(490)
    assert.ok((await history()) && !(await draft()))
    assert.equal(requests.slice(explicitSend).filter(p => p.endsWith('/chat/completions')).length, 1)
    await capture('group-resumed')
    report = {
      blank: false,
      packaged,
      retainedUntilExplicit: true,
      submitBlocked: true,
      cancelledOnce: true,
      history: true,
      retiredModel: true,
      sentAfterConfirmation: 1,
      draft: true
    }
  }
  assert.equal(await label(), '专属 GPT')
  await product(() => document.querySelector('.ag-account').click())
  await until('logout', () =>
    product(() => !!document.querySelector('.ag-settings .ag-foot:last-child button'))
  )
  await product(() => document.querySelector('.ag-settings .ag-foot:last-child button').click())
  await until('confirm logout', () =>
    product(() => !!document.querySelector('.ag-settings .ag-foot:last-child button.ag-primary'))
  )
  await product(() => document.querySelector('.ag-settings .ag-foot:last-child button.ag-primary').click())
  await btn('用 AG 账户登录').waitFor({ state: 'visible' })
  await until('logged out', async () => !(await read()).views)
  const after = requests.slice(before)
  assert.equal(after.filter(x => x.endsWith('/token')).length, 1)
  assert.equal(after.filter(x => x.endsWith('/revoke')).length, 1)
  const modelRequests = requests
    .slice(before, explicitSend === -1 ? undefined : explicitSend)
    .filter(
      x =>
        ![
          '/api/v1/desktop/capabilities',
          '/api/v1/desktop/token',
          '/api/v1/desktop/revoke',
          '/v1/models',
          '/v1/usage'
        ].includes(x)
    ).length
  assert.equal(modelRequests, 0)
  await writeFile(
    join(output, packaged ? 'group-recovery.json' : 'group-thread.json'),
    JSON.stringify({ ...report, ...expected, automaticRequests: modelRequests, revoked: true }, null, 2) +
      '\n'
  )
  console.log('Group recovery complete', report)
}
