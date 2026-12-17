// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strikePath } from '../src/turn-activity.ts'
const sheet = (name: string) => readFileSync(new URL('../src/native/' + name + '.css', import.meta.url), 'utf8')

test('ACT03 matches all eight 14-unit cells, including the short baseline and flat tip', () => {
  const cells = Array.from({ length: 8 }, (): string[] => [])
  const rectangles = [...strikePath.matchAll(/M(\d+) (\d+)h(\d+)v2h-\3Z/g)]
  assert.equal(rectangles.map(r => r[0]).join(''), strikePath)
  for (const [, x, y, width] of rectangles) {
    cells[Math.floor(Number(x) / 14)].push([Number(x) % 14, y, width].join(','))
  }
  const base = '0,11,5'
  const short = '0,11,3'
  const meet = ['6,1,3', '6,11,3', '8,3,3', '8,9,3', '10,5,3', '10,7,3']
  const full = [...meet, '12,6,2']
  assert.deepEqual(cells, [
    [base],
    [short],
    [base, ...meet.slice(0, 2)],
    [base, ...meet.slice(0, 4)],
    [base, ...meet],
    [base, ...full],
    [short, ...full],
    [base, ...full]
  ])
})

test('ACT03 starts and rests on frame 6 and holds for 320/120/120/120/120/720/200/280 ms', () => {
  const css = sheet('turn-activity')
  const [rules, frames] = css.split('@keyframes ag-turn-strike')
  assert.match(rules, /transform-box: view-box;\s*transform: translateX\(-500%\)/)
  assert.match(rules, /prefers-reduced-motion: no-preference\) and \(forced-colors: none\)/)
  assert.match(rules, /\[data-ag-activity='running'\] > path\s*\{\s*animation: ag-turn-strike/)
  assert.ok(rules.includes('animation: ag-turn-strike 2000ms steps(1, end) -800ms infinite;'))
  assert.equal(rules.match(/animation:/g)?.length, 1)
  assert.match(rules, /forced-colors: active[^}]+CanvasText/)
  const stops = [...frames.matchAll(/(\d+)%(?:,\s*100%)?\s*\{\s*transform: translateX\((-?\d+)%\)/g)]
  assert.deepEqual(stops.map(m => Number(m[1]) * 20), [0, 320, 440, 560, 680, 800, 1520, 1720])
  assert.deepEqual(stops.map(m => Number(m[2])), [0, -100, -200, -300, -400, -500, -600, -700])
  const native = sheet('indicators')
  assert.match(native, /\[data-chat-running\]\[data-holding\][^{]+\{\s*animation: none;/)
  assert.match(native, /\[data-question-key\], \[data-approval-key\][^{]+\{\s*animation: none;/)
})

test("real staged disclosure and live region agree on a capped step, including a 4m45s turn", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/turn-activity.test.ts:54 | Removed indicator-ui/chatClient and extracted private React components. Needs public turn/continuation indicator lifecycle; static ACT03 cases recovered separately.")
})

test("continuation requires streaming text in the active step, never a pending tool or an old reply", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/turn-activity.test.ts:77 | Removed indicator-ui/chatClient and extracted private React components. Needs public turn/continuation indicator lifecycle; static ACT03 cases recovered separately.")
})

test("VI-00002 changes only the native whale and its adjacent shimmer flag", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/turn-activity.test.ts:114 | Removed indicator-ui/chatClient and extracted private React components. Needs public turn/continuation indicator lifecycle; static ACT03 cases recovered separately.")
})

test("the staged icon follows document visibility and native pause, with no listener after unmount", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/turn-activity.test.ts:139 | Removed indicator-ui/chatClient and extracted private React components. Needs public turn/continuation indicator lifecycle; static ACT03 cases recovered separately.")
})
