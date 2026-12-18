import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closePreference } from '../src/main/close-preference.ts'
import { idleWork, QuitDecision, type QuitBox } from '../src/main/lifecycle.ts'

for (const platform of ['win32', 'darwin']) {
  test(
    platform + ': close preference survives reopening, never overrides explicit quit or busy confirmation',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'ag-close-'))
      try {
        const fresh = () => closePreference(root, platform)
        const preference = fresh()
        const boxes: QuitBox[] = []
        let active = false
        let release: () => void = () => {}
        const decision = new QuitDecision({
          platform,
          preference,
          inspect: () => (active ? Promise.resolve({ ...idleWork, active }) : undefined),
          focus: () => {},
          show: box =>
            new Promise(resolve => {
              boxes.push(box)
              release = () => resolve({ response: box.cancelId })
            })
        })
        assert.equal(preference(), platform === 'darwin' ? 'background' : 'ask')
        for (const invalid of ['quit-now', true, 0, null, { quit: true }])
          assert.throws(() => preference(invalid))
        preference('background')
        assert.equal(fresh()(), 'background')
        assert.equal(await decision.close(), 'background')
        assert.equal(await decision.quit(), true)
        preference('quit')
        assert.equal(fresh()(), 'quit')
        assert.equal(await decision.close(), 'quit')
        assert.equal(boxes.length, 0)
        active = true
        const first = decision.close()
        assert.equal(decision.close(), first)
        await Promise.resolve()
        assert.equal(boxes.length, 1)
        assert.equal(boxes[0].buttons.length, 2)
        release()
        assert.equal(await first, 'stay')
        preference('background')
        const explicit = decision.quit()
        await Promise.resolve()
        assert.equal(boxes.length, 2)
        release()
        assert.equal(await explicit, false)
        active = false
        preference('ask')
        assert.equal(fresh()(), 'ask')
        const asking = decision.close()
        assert.equal(boxes[2].buttons.length, 3)
        release()
        assert.equal(await asking, 'stay')
        writeFileSync(join(root, 'ag-window-close'), 'quit now')
        assert.notEqual(fresh()(), 'quit')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
}
