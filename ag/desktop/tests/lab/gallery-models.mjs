import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFile, stat } from 'node:fs/promises'

export async function verifyModelPage(page, output, local, validIds, capture) {
  const url = pathToFileURL(join(output, 'models.html')).href
  const json = async path => JSON.parse(await readFile(join(output, 'evidence', path + '.json'), 'utf8'))
  const proof = (await json('model-wire')).proof.filter(r => r.source === 'index')
  const gateway = (await json('gateway-effort')).runs
  const composite = gateway.find(r => r.platform === 'composite' && r.effortCase === 'normal')
  await page.goto(url + '#claude-sonnet-4-6')
  assert.equal(await page.innerText('#id'), 'claude-sonnet-4-6')
  const select = page.locator('#pick'),
    count = await select.locator('option').count()
  assert.equal(count, proof.length + 1)
  for (const m of proof) {
    await select.selectOption(m.id)
    const details = await page.evaluate(() => {
      const n = k => Number(document.getElementById(k).textContent.replaceAll(',', ''))
      return {
        id: document.getElementById('id').innerText,
        cap: n('cap'),
        threshold: n('threshold'),
        limit: n('output'),
        sent: Array.from(document.querySelectorAll('#list tr'), tr =>
          Number(tr.lastElementChild.innerText.replaceAll(',', ''))
        )
      }
    })
    assert.deepEqual(details, {
      id: m.id,
      cap: m.window,
      threshold: m.compact,
      limit: m.output,
      sent: composite.checks.filter(r => r.id === m.id).map(r => r.output)
    })
  }
  const layouts = []
  for (const lang of ['zh', 'en']) {
    await page.locator('#' + lang).click()
    const links = await page.locator('a').evaluateAll(nodes => nodes.map(n => n.href))
    for (const ref of links) {
      const key = local(ref)
      assert.ok((await stat(join(output, key))).isFile())
      if (key === 'gallery.html') assert.ok(validIds.includes(new URL(ref).hash.slice(1)))
    }
    await page.fill('#q', 'EMPTY-unknown-ID')
    assert.ok((await page.isVisible('#empty')) && (await select.isDisabled()))
    await page.fill('#q', 'Gpt-6.3-Astra')
    assert.equal(await page.innerText('#id'), 'gpt-6.3-astra')
    assert.ok(await page.isVisible('#policy'))
    assert.equal(await page.locator('#actions tr').count(), 4)
    await page.fill('#q', '')
    await page.locator('#next').click()
    assert.notEqual(await page.innerText('#id'), 'gpt-6.3-astra')
    await page.locator('#previous').click()
    assert.equal(await page.innerText('#id'), 'gpt-6.3-astra')
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme })
      for (const width of [320, 390, 525, 720, 860, 1280]) {
        await page.setViewportSize({ width, height: 940 })
        for (const model of [
          'jev-alias',
          'gemini-3.1-pro-preview-customtools',
          'claude-sonnet-4-6',
          'claude-haiku-5-5'
        ]) {
          await select.selectOption(model)
          const status = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - innerWidth,
            bad: [...document.querySelectorAll('button,th,td,dt,dd,h1,h2,header,footer,a,p,small')]
              .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
              .map(el => el.id || el.tagName),
            han: /[\u4e00-\u9fff]/.test(document.querySelector('main').innerText),
            policy: !document.getElementById('policy').hidden
          }))
          assert.deepEqual(
            status,
            { overflow: 0, bad: [], han: lang === 'zh', policy: model === 'claude-haiku-5-5' },
            lang + ' ' + width + ' ' + model
          )
        }
        if (capture && [390, 1280].includes(width)) {
          await page.evaluate(() => window.scrollTo(0, 0))
          await page.screenshot({
            path: join(capture, 'models-' + lang + '-' + colorScheme + '-' + width + '.png'),
            fullPage: true
          })
        }
        layouts.push({ width, colorScheme, lang })
      }
    }
  }
  return { records: count, layouts }
}
