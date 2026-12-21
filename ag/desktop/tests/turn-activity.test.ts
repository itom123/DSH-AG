import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { strikePath } from '../src/turn-activity.ts'

const { chatClient } = await import(new URL('../scripts/ui-copy.mjs', import.meta.url).href)
const { runningActivity } = await import(new URL('../scripts/indicator-ui.mjs', import.meta.url).href)
const source = readFileSync(
  process.env.AG_USAGE_CHAT ??
    new URL('../node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js', import.meta.url),
  'utf8'
)
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const replaceOnce = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2)
  return text.replace(from, () => to)
}
const sheet = (name: string) =>
  readFileSync(new URL('../src/native/' + name + '.css', import.meta.url), 'utf8')

test('VI-00002 changes only the native whale and its adjacent shimmer flag', () => {
  assert.equal(hash(source), 'e5d7810390247698b94119560f46708b095d2c3901925c7118b583634f322e7a')
  const patched: string = runningActivity(source, replaceOnce)
  const end = 'const RunningStatus='
  const original = source.slice(source.indexOf('const REST_PATH='), source.indexOf(end))
  const adapter = patched.slice(patched.indexOf('const AgTurnActivity='), patched.indexOf(end))
  assert.match(original, /function RunningWhaleTail\(\)/)
  assert.match(adapter, /ChatView_module_css_default\.runningIcon,/)
  assert.doesNotMatch(adapter, /setInterval|setTimeout|requestAnimationFrame|Date\.now/)
  assert.ok(chatClient(source).includes(adapter))
  assert.throws(() => runningActivity(patched, replaceOnce))
  // Reversing just this patch must restore every byte, including the live
  // region, duration formatter, holding state, disclosure and actions.
  const restored = replaceOnce(patched, adapter, original)
    .replace('(AgTurnActivity,{paused})', '(RunningWhaleTail,{})')
    .replace(
      'TextShimmer,{active:false,className:ChatView_module_css_default.runningText',
      'TextShimmer,{active:!holding,className:ChatView_module_css_default.runningText'
    )
  assert.equal(hash(restored), hash(source))
  assert.match(patched, /RunningStatus,\{startTime:runningStartTime,paused:disconnected,holding,t\}/)
  assert.match(patched, /_runningContent\{[^}]*height:calc\(28px \+ var\(--dsh-content-font-delta,0px\)\)/)
  assert.match(patched, /_runningIcon\{(?:\w+:calc\(14px \+ var\(--dsh-content-font-delta,0px\)\);){2}/)
})

test('the staged icon follows document visibility and native pause, with no listener after unmount', () => {
  const chat: string = chatClient(source)
  const start = chat.indexOf('const AgTurnActivity=')
  const adapter = chat.slice(start, chat.indexOf('const RunningStatus=', start))
  const page = Object.assign(new EventTarget(), { hidden: true })
  let signals = 0
  let unsubscribe: (() => void) | undefined
  const icon = runInNewContext(adapter + 'AgTurnActivity', {
    document: page,
    react: {
      useSyncExternalStore(subscribe: (fn: () => void) => () => void, read: () => boolean) {
        unsubscribe ??= subscribe(() => signals++)
        return read()
      }
    },
    react_jsx_runtime: { jsx: (type: string, props: object) => ({ type, ...props }) },
    ChatView_module_css_default: { runningIcon: 'native-icon' }
  })
  const draw = (paused = false) => {
    const slot = icon({ paused })
    assert.equal(slot.type, 'span')
    assert.equal(slot.className, 'native-icon')
    assert.equal(slot['aria-hidden'], 'true')
    const svg = slot.children
    assert.equal(svg.viewBox, '0 0 14 14')
    assert.equal(svg.focusable, 'false')
    assert.equal(svg.children.d, strikePath)
    assert.equal(svg.children.fill, 'currentColor')
    return svg['data-ag-activity']
  }
  assert.equal(draw(), 'hidden')
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(signals, 1)
  assert.equal(draw(), 'running')
  assert.equal(draw(true), 'paused')
  assert.equal(draw(), 'running')
  assert.ok(unsubscribe)
  unsubscribe()
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(signals, 1)
})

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
  assert.deepEqual(
    stops.map(m => Number(m[1]) * 20),
    [0, 320, 440, 560, 680, 800, 1520, 1720]
  )
  assert.deepEqual(
    stops.map(m => Number(m[2])),
    [0, -100, -200, -300, -400, -500, -600, -700]
  )
  const native = sheet('indicators')
  assert.match(native, /\[data-chat-running\]\[data-holding\][^{]+\{\s*animation: none;/)
  assert.match(native, /\[data-question-key\], \[data-approval-key\][^{]+\{\s*animation: none;/)
})
