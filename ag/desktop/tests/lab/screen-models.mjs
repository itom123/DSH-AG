import assert from 'node:assert/strict'

// Save a synthetic pre-policy preference with the real LocalStore before
// login. No edit to a real profile, native event log or application bundle.
const legacy = 'gpt-6.1-sol-xhigh'
const selectable = 'custom-max'
const base = 'gpt-6.1-sol'
const visible = [
  'claude-contract',
  'claude-haiku-5-5',
  base,
  'gpt-6.3-astra',
  'deepseek-contract',
  'kimi-k3.1-pro-highspeed',
  'custom-max'
]
const excluded = [
  'claude-haiku-4-5-20251001',
  'claude-mythos-5-2',
  'gpt-reserve',
  'codex-auto-review',
  'gpt-6-max',
  'gpt-6-xhigh',
  'gpt-6-astra-ultra',
  legacy
]
let mode = 'normal'
const source = [
  { id: 'gpt-reserve' },
  { id: 'deepseek-contract' },
  { id: 'gpt-6-max' },
  { id: 'claude-contract' },
  { id: 'claude-haiku-4-5-20251001' },
  { id: 'claude-haiku-5-5' },
  { id: 'claude-mythos-5-2' },
  { id: 'codex-auto-review' },
  { id: 'gpt-6-xhigh' },
  { id: 'gpt-6-astra-ultra' },
  { id: base, context_window: 128000, supported_reasoning_levels: ['low', 'high', 'xhigh'] },
  { id: legacy, context_window: 128000, supported_reasoning_levels: ['high', 'xhigh'] },
  { id: 'gpt-6.3-astra' },
  { id: 'gpt-image-2' },
  { id: 'no-tools', supports_tools: false },
  { id: 'kimi-k3.1-pro-highspeed' },
  { id: 'custom-max' }
]

export async function models({
  customer,
  product,
  until,
  press,
  input,
  send,
  calls,
  snap,
  wait,
  click,
  theme,
  restart
}) {
  const saved = customer ? selectable : legacy
  const selected = '!!document.querySelector(\'[data-model-id="' + saved + '"]\')'
  const active = () => calls.filter(c => !c.title)
  const ready = () =>
    document.querySelector('button[aria-label="Send message"]') &&
    !document.querySelector('[aria-selected="true"] [data-state="ongoing"]')
  const received = async tag => {
    await until('()=>document.body.innerText.includes("Received-' + tag + '")')
    await until(ready)
    await wait(255)
  }
  const openMenu = async () => {
    await click(() => document.querySelector('button[aria-haspopup="menu"]:has([data-model-id])'))
    await until(() => !!document.querySelector('button[role="menuitem"]:has([data-model-id])'))
    await click(() => document.querySelector('button[role="menuitem"]:has([data-model-id])'))
    await until(() => document.activeElement?.getAttribute('role') === 'searchbox')
  }
  const rows = () =>
    product(() =>
      Array.from(
        document.querySelectorAll('[data-menu-group] button[role="menuitemradio"] [data-model-id]'),
        el => el.dataset.modelId
      )
    )
  const hierarchy = {}
  const checkHierarchy = async (key, vendors) => {
    const observed = await product(() => {
      const list = document.querySelector(
        '[data-model-menu] [role="menu"], [role="listbox"]:has([data-menu-group])'
      )
      const card = list.parentElement
      const titles = card.querySelectorAll('[data-ag-model-group]')
      const title = titles[0]
      return {
        id: title?.dataset.agModelGroup,
        name: title?.textContent,
        count: titles.length,
        occurrences: card.textContent.split('Symphony · Studio').length - 1,
        first:
          title?.tagName === 'H2' &&
          title === card.querySelector(':scope > :not([aria-hidden="true"])') &&
          title.title === title.textContent &&
          title.getBoundingClientRect().height > 0 &&
          title.getBoundingClientRect().bottom <= list.getBoundingClientRect().top,
        focus: title?.tabIndex,
        vendors: Array.from(
          list.querySelectorAll(':scope > [data-menu-group] > [data-menu-group-heading]'),
          h => {
            if (h.tabIndex >= 0 || !h.id || h.parentElement.getAttribute('aria-labelledby') !== h.id)
              return null
            return h.textContent
          }
        )
      }
    })
    assert.deepEqual(observed, {
      id: 'ag-1',
      name: 'Symphony · Studio',
      count: 1,
      occurrences: 1,
      first: true,
      focus: -1,
      vendors
    })
    // An IME confirmation belongs to the search input, never the highlighted
    // model. Exercise the real React key handlers without committing a row.
    assert.ok(
      await product(() => {
        const input = document.activeElement
        const event = new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          isComposing: true
        })
        return (
          input?.tagName === 'INPUT' &&
          event.isComposing &&
          input.dispatchEvent(event) &&
          document.activeElement === input
        )
      })
    )
    hierarchy[key] = observed
  }
  const vendors = ['Anthropic', 'OpenAI', 'DeepSeek', 'Moonshot', 'Other models']
  const effort = async level => {
    await click(() => document.querySelector('.ag-effort'))
    await until(() => !!document.querySelector('.ag-tuning select'))
    assert.ok(
      await product(
        '()=>Array.from(document.querySelector(".ag-tuning select").options).some(o=>o.value===' +
          JSON.stringify(level) +
          '&&!o.disabled)'
      )
    )
    await product(
      '()=>{const e=document.querySelector(".ag-tuning select");e.value=' +
        JSON.stringify(level) +
        ';e.dispatchEvent(new Event("change",{bubbles:true}))}'
    )
    await click(() => document.querySelector('.ag-tuning .ag-apply'))
    await until(() => !document.querySelector('.ag-tuning'))
  }
  const sync = async state => {
    mode = state
    const failed = await product(async () => !!(await window.__AG_PRODUCT__.connect(1)).error)
    assert.equal(failed, ['offline', 'empty', 'denied'].includes(state))
    await wait(330)
  }
  await until('()=>' + selected)
  await send('saved')
  await received('saved')
  assert.equal(active()[0].model, saved)
  assert.equal(active()[0].effort, undefined)
  await effort('high')
  const key = await product(
    () => document.querySelector('[aria-selected="true"][data-row-key^="session:"]').dataset.rowKey
  )
  // An explicit new account default must never rewrite this conversation.
  assert.equal(
    await product(async () => !!(await window.__AG_PRODUCT__.setDefault(1, 'claude-contract')).error),
    false
  )
  await wait(380)
  await restart()
  await until('()=>!!document.querySelector(\'[data-row-key="' + key + '"]\')')
  await product('()=>document.querySelector(\'[data-row-key="' + key + '"]\').click()')
  await until('()=>document.body.innerText.includes("Received-saved")&&' + selected)
  await send('resumed')
  await received('resumed')
  assert.equal(active()[1].model, saved)
  assert.equal(active()[1].effort, 'high')
  await snap('models-legacy')
  await openMenu()
  assert.deepEqual(await rows(), visible)
  await checkHierarchy('menu', vendors)
  const headings = await product(() =>
    Array.from(document.querySelectorAll('[data-menu-group-heading]'), heading => {
      const mark = heading.querySelector('[data-ag-family]')
      return {
        family: mark?.dataset.agFamily ?? '',
        label: heading.textContent,
        focus: heading.tabIndex,
        named: heading.parentElement.getAttribute('aria-labelledby') === heading.id,
        logo: !!mark && getComputedStyle(mark, '::before').maskImage !== 'none'
      }
    })
  )
  assert.deepEqual(
    headings.map(h => h.family),
    ['Anthropic', 'OpenAI', 'DeepSeek', 'Moonshot', '']
  )
  assert.ok(headings.every(h => h.named && h.focus < 0 && (!h.family || h.logo)))
  assert.ok(
    await product(() =>
      Array.from(document.querySelectorAll('[data-menu-group] [data-model-id]')).every(
        e => e.dataset.providerId === 'ag-1'
      )
    )
  )
  await snap('models-menu')
  await input('gpt-6.1-sol')
  await until(() => document.querySelectorAll('[data-menu-group] [data-model-id]').length === 1)
  assert.deepEqual(await rows(), [base])
  await checkHierarchy('search', ['OpenAI'])
  assert.ok(
    await product(() => {
      const search = document.activeElement
      const row = document.getElementById(search.getAttribute('aria-activedescendant'))
      return (
        search.getAttribute('role') === 'searchbox' &&
        row?.getAttribute('role') === 'menuitemradio' &&
        row.querySelector('[data-model-id]')?.dataset.modelId === 'gpt-6.1-sol'
      )
    })
  )
  await snap('models-search')
  await press('Escape')
  await press('Escape')
  await until(() => !document.querySelector('[role="menuitem"]:has([data-model-id])'))
  await click(() => document.querySelector('.ag-pressure'))
  await until(() => !!document.querySelector('.ag-compact-guide'))
  const measure = () =>
    product(() => ({
      limit: document.querySelector('.ag-tuning output').innerText,
      copy: document.querySelector('.ag-compact-guide').innerText
    }))
  await click(() => document.querySelector('.ag-compact-guide summary'))
  const original = await measure()
  assert.equal(original.limit, '89,600 tokens')
  for (const term of ['70%', '16%', '19,169', '4,096', 'overflow', 'fail'])
    assert.ok(original.copy.includes(term), term)
  await product(() => {
    const e = document.querySelector('.ag-tuning input')
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, '32000')
    e.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.ag-compact-guide').scrollIntoView({ block: 'end' })
  })
  await until(() => document.querySelector('.ag-tuning output')?.innerText === '22,400 tokens')
  const proposed = await measure()
  assert.ok(proposed.copy.includes('3,840'))
  assert.ok(
    await product(() => document.querySelector('.ag-tuning .ag-route-note').innerText.includes('89,600'))
  )
  assert.ok(
    await product(() => {
      const guide = document.querySelector('.ag-compact-guide')
      guide.scrollIntoView({ block: 'end' })
      return (
        guide.getBoundingClientRect().bottom <=
        document.querySelector('.ag-tuning footer').getBoundingClientRect().top + 1
      )
    })
  )
  await snap('models-compaction')
  await press('Escape')
  await until(() => !document.querySelector('.ag-tuning'))
  await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
  await input('Screen-pending')
  const draft = () =>
    document.querySelector('[contenteditable][role="textbox"]')?.innerText.includes('Screen-pending')
  await until(draft)
  await sync('offline')
  await openMenu()
  assert.deepEqual(await rows(), visible)
  await press('Escape')
  await press('Escape')
  await sync('restricted')
  await until(() => !!document.querySelector('.ag-route-attention[aria-description*="effort"]'))
  assert.ok(await product(draft))
  assert.equal(
    await product(() => !!document.querySelector('button[aria-label="Send message"]:enabled')),
    false
  )
  await snap('models-effort-blocked')
  await sync('retired')
  await until(
    '()=>!!document.querySelector(".ag-route-attention")&&' +
      'document.querySelector(".ag-missing-route")?.innerText.includes(' +
      JSON.stringify(saved) +
      ')'
  )
  await snap('models-blocked')
  assert.ok(await product(draft))
  assert.equal(
    await product(() => !!document.querySelector('button[aria-label="Send message"]:enabled')),
    false
  )
  await click(() => document.querySelector('.ag-route-attention'))
  await until(() => !!document.querySelector('.ag-group-popover .ag-selector'))
  const choices = await product(() =>
    Array.from(document.querySelectorAll('.ag-selector select:last-of-type option'), e => e.value)
  )
  assert.ok(excluded.every(id => !choices.includes(id)) && !choices.includes(saved))
  assert.ok(visible.filter(id => id !== saved).every(id => choices.includes(id)))
  assert.ok(
    await product(() => document.querySelector('.ag-route-note').innerText.includes('no longer listed'))
  )
  await snap('models-replace')
  await press('Escape')
  await theme('dark')
  await click(() => document.querySelector('button[aria-haspopup="menu"][aria-label*="model" i]'))
  await until(() => document.activeElement?.getAttribute('role') === 'searchbox')
  await snap('models-dark')
  await input('gpt')
  await until(() => document.querySelectorAll('[data-menu-group] [data-model-id]').length === 2)
  await press('Down')
  await until(
    () => document.querySelector('[data-highlighted] [data-model-id]')?.dataset.modelId === 'gpt-6.3-astra'
  )
  await press('Up')
  await until(
    () =>
      document.querySelector('[data-menu-group] [data-highlighted] [data-model-id]')?.dataset.modelId ===
      'gpt-6.1-sol'
  )
  await press('Enter')
  await until(
    () =>
      !!document.querySelector('button[aria-haspopup="menu"] [data-model-id="gpt-6.1-sol"]') &&
      !document.querySelector('.ag-route-attention')
  )
  await effort('xhigh')
  assert.equal(active().length, 2)
  assert.ok(await product(draft))
  await snap('models-draft')
  await click(() => document.querySelector('button[aria-label="Send message"]:enabled'))
  await received('pending')
  assert.ok(await product(() => document.body.innerText.includes('Received-saved')))
  assert.deepEqual(
    active().map(c => [c.tag, c.model, c.effort]),
    [
      ['saved', saved, undefined],
      ['resumed', saved, 'high'],
      ['pending', base, 'xhigh']
    ]
  )
  await snap('models-sent')
  for (const failure of ['empty', 'denied']) {
    await sync(failure)
    await until(() => document.querySelector('.ag-missing-route')?.innerText.includes('gpt-6.1-sol'))
    assert.equal(
      await product(() => !!document.querySelector('button[aria-label="Send message"]:enabled')),
      false
    )
    await sync('normal')
    await until(
      () =>
        !!document.querySelector('button[aria-haspopup="menu"] [data-model-id="gpt-6.1-sol"]') &&
        !document.querySelector('.ag-route-attention')
    )
  }
  assert.equal(active().length, 3)
  await product(() => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
  await input('/model')
  await until(() => document.querySelector('[role="option"]') && document.body.innerText.includes('/model'))
  await press('Enter')
  await until(() =>
    Array.from(document.querySelectorAll('[role="listbox"] [role="option"]')).some(el =>
      el.innerText.includes('claude-contract')
    )
  )
  const slash = await product(() =>
    Array.from(document.querySelectorAll('[role="listbox"] [role="option"]'), el => el.innerText)
  )
  assert.ok(
    excluded.every(id => !slash.some(label => label.includes(id))) &&
      visible.every(id => slash.some(label => label.includes(id)))
  )
  assert.deepEqual(slash, visible)
  await checkHierarchy('slash', vendors)
  assert.deepEqual(
    await product(() =>
      Array.from(document.querySelectorAll('[role="listbox"] [data-ag-family]'), el => el.dataset.agFamily)
    ),
    ['Anthropic', 'OpenAI', 'DeepSeek', 'Moonshot']
  )
  await snap('models-command')
  await input('gpt-6')
  await until(() => document.querySelectorAll('[role="listbox"] [role="option"]').length === 2)
  await checkHierarchy('slashSearch', ['OpenAI'])
  await press('Down')
  await until(
    () => document.querySelector('[role="listbox"] [aria-selected="true"]')?.innerText === 'gpt-6.3-astra'
  )
  await press('Up')
  await until(
    () => document.querySelector('[role="listbox"] [aria-selected="true"]')?.innerText === 'gpt-6.1-sol'
  )
  await press('Escape')
  await until(() => !document.querySelector('[role="listbox"] [data-ag-family]'))
  assert.equal(active().length, 3)
  return {
    slash,
    ...(customer && { selected: saved, replacements: choices }),
    emptyAndDeniedCleared: true,
    obsoleteEffortBlocked: true,
    source: source.map(r => r.id),
    visible,
    excluded,
    headings,
    hierarchy,
    original,
    proposed,
    explicit: active(),
    reopened: true,
    transientKept: true,
    blockedUntilChoice: true,
    draftPreserved: true
  }
}

models.seed = async ({ app, data, site, fixture }) => {
  const { LocalStore } = await import('../../src/main/storage.ts')
  const store = new LocalStore(data, site, {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text =>
      Buffer.from(
        await app.evaluate(
          async ({ safeStorage }, value) => (await safeStorage.encryptStringAsync(value)).toString('base64'),
          text
        ),
        'base64'
      )
  })
  await store.saveProfile(String(fixture.user_id), { models: { [fixture.group_id]: legacy } })
}
// The customer picker cannot create a hidden pre-policy alias. Use the
// supported model action after login and before opening the workspace. The
// review probe above still checks the old alias byte-for-byte.
models.select = async ({ tab }) => {
  const chosen = await tab.evaluate(async id => {
    const state = await window.ag.send({ type: 'model', id })
    return state.model
  }, selectable)
  assert.equal(chosen, selectable)
}
models.catalog = (res, customer) => {
  const saved = customer ? selectable : legacy
  if (mode === 'offline') return res.writeHead(503).end('{}')
  if (mode === 'denied') return res.writeHead(403).end('{}')
  return res.end(
    JSON.stringify({
      data:
        mode === 'empty'
          ? []
          : source
              .filter(row => mode !== 'retired' || row.id !== saved)
              .map(row =>
                row.id === saved
                  ? {
                      ...row,
                      context_window: 128000,
                      supported_reasoning_levels: mode === 'restricted' ? ['xhigh'] : ['high', 'xhigh']
                    }
                  : row
              )
    })
  )
}
