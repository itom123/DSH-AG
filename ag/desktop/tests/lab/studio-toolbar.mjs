import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function chooseAsk(product, check) {
  await product(() => document.querySelector('[data-slot="conversation.input.permission"] button').click())
  await check(() => document.body.innerText.includes('每次询问'))
  await product(() =>
    [...document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],span,div')]
      .filter(e => e.textContent.trim() === '每次询问')
      .at(-1)
      .click()
  )
  await check(() =>
    document
      .querySelector('[data-slot="conversation.input.permission"] button')
      ?.ariaLabel?.includes('每次询问')
  )
}

// Resize the real DSH composer, not a mock. Its ResizeObserver, native
// model/permission menus, AG slots and voice control stay mounted together.
export async function checkToolbar({
  product,
  output,
  capture,
  voice = false,
  ask = false,
  english = false
}) {
  // AG approval art exists only in DSH clients staged by scripts/runtime.mjs.
  // Name that precondition instead of failing on geometry at the first width.
  const staged = await product(
    () => !!document.querySelector('[data-slot="conversation.input.permission"] button svg[data-ag-approval]')
  )
  assert.ok(
    staged,
    'No AG approval glyph in the composer: DSH clients are unstaged. Set AG_SHIPPED to a runtime staged from this revision (node scripts/runtime.mjs).'
  )
  const samples = await product(async () => {
    const card = document.querySelector('[data-composer-card]')
    const parent = card.parentElement
    const old = parent.getAttribute('style')
    const settle = () =>
      new Promise(done =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      )
    const result = []
    const pixels = el => {
      const box = el.getBoundingClientRect()
      return [box.left, box.top, box.width, box.height].map(Math.round)
    }
    try {
      for (const inputWidth of [
        712, 711, 577, 576, 575, 478, 434, 433, 390, 389, 368, 325, 315, 314, 280, 260
      ]) {
        parent.style.cssText =
          (old || '') + ';box-sizing:content-box;width:' + inputWidth + 'px;max-width:none;flex-shrink:0'
        await settle()
        const rect = card.getBoundingClientRect()
        const row = card.querySelector('[data-slot="conversation.input.left"]').parentElement.parentElement
        const actions = [...row.querySelectorAll('button[aria-label]')]
          .filter(el => el.getBoundingClientRect().width)
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
        const buttons = actions.map(el => {
          const [x, y, w, h] = pixels(el)
          const glyph = Array.from(el.querySelectorAll('svg')).find(s => s.getBoundingClientRect().width > 0)
          return {
            x,
            y,
            w,
            h,
            glyph: !!glyph && getComputedStyle(glyph).maskImage !== 'none',
            label: el.ariaLabel.slice(0, 6)
          }
        })
        const model = row.querySelector('[data-slot="conversation.input.model"] button')
        const visibleModel = model.querySelector('[data-model-id]')?.getBoundingClientRect().width > 0
        const modelIcon = [...model.querySelectorAll('svg')].some(
          s => s.getBoundingClientRect().width >= 14 && getComputedStyle(s).maskImage !== 'none'
        )
        const permission = row.querySelector('[data-slot="conversation.input.permission"] button')
        const asked = /(每次询问|Always ask)$/.test(permission.ariaLabel)
        const sourceGlyph = permission.querySelector('span:first-child>svg[data-ag-approval]')
        const permissionGlyph =
          !!sourceGlyph &&
          !!sourceGlyph.querySelector('path[d]') &&
          sourceGlyph.getBoundingClientRect().width === 16 &&
          getComputedStyle(sourceGlyph).visibility === 'visible' &&
          asked === (sourceGlyph.dataset.agApproval === 'ask')
        const permissionCompact = [...permission.querySelectorAll(':scope>span')].every(
          el => !el.textContent.trim() || !el.offsetWidth
        )
        const centers = buttons.map(({ y, h }) => y + h / 2)
        const measure = {
          width: Math.round(rect.width),
          buttons: buttons.length,
          asked,
          permissionGlyph,
          permissionCompact,
          height: Math.round(row.getBoundingClientRect().height),
          centerDelta: Math.max(...centers) - Math.min(...centers),
          inline: buttons.every(
            ({ x, w, h }, i, b) =>
              w >= 24 &&
              h >= 24 &&
              x >= rect.x - 1 &&
              x + w <= rect.right + 1 &&
              (!i || b[i - 1].x + b[i - 1].w <= x + 1)
          ),
          compact: !visibleModel,
          modelAccessible: !!(visibleModel || modelIcon),
          agIconsOnly: [...row.querySelectorAll('.ag-composer button>span')].every(s => !s.offsetWidth),
          modelTitle: !!model.title,
          labels: actions.every(el => el.ariaLabel.trim().length > 0)
        }
        if (
          !measure.inline ||
          measure.centerDelta > 1 ||
          measure.width !== inputWidth ||
          !measure.modelAccessible ||
          !measure.permissionGlyph ||
          (inputWidth <= 434 && !measure.permissionCompact)
        )
          measure.geometry = buttons
        result.push(measure)
      }
      return result
    } finally {
      if (old === null) parent.removeAttribute('style')
      else parent.setAttribute('style', old)
      await settle()
    }
  })
  const name = (english ? 'en-' : '') + (ask ? 'ask-' : '') + (voice ? 'voice-toolbar' : 'task-toolbar')
  await writeFile(join(output, name + '.json'), JSON.stringify(samples, null, 2) + '\n')
  for (const s of samples) {
    assert.equal(s.geometry, undefined, JSON.stringify(s))
    assert.equal(s.buttons, voice ? 8 : 7, 'action count at ' + s.width)
    assert.equal(s.asked, ask, name)
    assert.ok(s.modelTitle && s.labels)
    assert.ok(s.width >= 390 || s.compact)
    assert.ok(s.width >= 576 || s.agIconsOnly)
  }
  if (ask) return
  await product(() => {
    const button = document.querySelector(
      '.ag-composer :is([aria-label="指挥画布"],[aria-label="Command graph"])'
    )
    button.dispatchEvent(
      new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', isPrimary: true })
    )
  })
  const result = await product(async () => {
    const end = Date.now() + 2100
    while (Date.now() < end) {
      const el = Array.from(document.querySelectorAll('[role="tooltip"]')).find(t =>
        t.innerText.includes('/ag')
      )
      if (el && el.getBoundingClientRect().width && getComputedStyle(el).visibility !== 'hidden') {
        const { x, y, right, bottom } = el.getBoundingClientRect()
        return {
          visible: x >= 0 && y >= 0 && right <= innerWidth + 1 && bottom <= innerHeight + 1,
          corner: getComputedStyle(el).borderRadius
        }
      }
      await new Promise(r => setTimeout(r, 80))
    }
    return null
  })
  assert.ok(result?.visible && result?.corner === '0px', 'Hover tooltip missing or clipped')
  if (!voice) await capture('task-hint')
  await product(() => {
    const button = document.querySelector(
      '.ag-composer :is([aria-label="指挥画布"],[aria-label="Command graph"])'
    )
    button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))
  })
  console.log('Composer sizes and native tooltip verified', name, samples.length)
}
