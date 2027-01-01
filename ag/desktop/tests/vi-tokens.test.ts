import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import postcss from 'postcss' // Vite's locked CSS parser, available via this project's hoisted install

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const sheet = postcss.parse(read('src/strike.css'))
type Token = { role: string; section: string; value: string; variants: Record<string, string> }
const register = JSON.parse(read('src/native/vi-register.json')) as {
  source: string
  tokens: Record<string, Token>
  components: {
    id: string
    files: string[]
    states: { required: string[]; notApplicable: Record<string, string> }
    sizes: Record<string, string>
    allowedTokens: string[]
  }[]
}
const prefix = '--ag-vi-'
const variants = ['dark', 'forcedColors', 'reducedMotionOrForcedColors'] as const
type Variant = (typeof variants)[number]
const recorded = new Map<string, { value?: string; variants: Partial<Record<Variant, string>> }>()
const approvedLayer = sheet.nodes.findIndex(
  n => n.type === 'comment' && n.text.startsWith('Approved VI foundation')
)
sheet.walkDecls(/^--ag-vi-/, d => {
  const scope = d.parent
  assert.equal(scope?.type, 'rule')
  if (scope?.type !== 'rule') return
  if (sheet.index(scope.parent?.type === 'atrule' ? scope.parent : scope) > approvedLayer) {
    assert.ok(register.tokens[d.prop], `${d.prop} is missing from the register`)
  }
  if (!register.tokens[d.prop]) return
  const entry = recorded.get(d.prop) ?? { variants: {} }
  const at = scope.parent?.type === 'atrule' ? scope.parent : undefined
  const selector = scope.selectors.join(', ')
  const shared = ':root, body'
  const themed = ':root, :root.dark, body[data-ds-dark-theme]'
  const dark = ':root.dark, body[data-ds-dark-theme]'
  let variant: Variant | undefined
  if (at?.params === '(prefers-reduced-motion: reduce), (forced-colors: active)' && selector === shared) {
    variant = 'reducedMotionOrForcedColors'
  } else if (at?.params === '(forced-colors: active)' && selector === themed) {
    variant = 'forcedColors'
  } else if (!at && selector === dark) {
    variant = 'dark'
  } else {
    assert.ok(!at && [':root', shared, themed].includes(selector), `${d.prop}: unexpected scope`)
  }
  assert.ok(
    !d.important && (variant ? !entry.variants[variant] : !entry.value),
    `${d.prop}: duplicate or important`
  )
  if (variant) entry.variants[variant] = d.value
  else entry.value = d.value
  recorded.set(d.prop, entry)
})

const token = (key: string, theme?: Variant): string => {
  const name = prefix + key
  const entry = recorded.get(name)
  assert.ok(entry?.value, `missing ${name}`)
  return (theme && entry.variants[theme]) || entry.value
}

test('approved sheet declarations and component contracts match the register', () => {
  assert.ok(approvedLayer >= 0)
  assert.equal(register.source, 'src/strike.css')
  for (const [key, { role, section, value, variants }] of Object.entries(register.tokens)) {
    assert.ok(role.trim())
    assert.match(section, /^0[2-6]$/)
    assert.deepEqual(recorded.get(key), { value, variants }, key)
  }
  const states = 'default hover focus pressed selected disabled readonly busy empty error success unknown'
    .split(' ')
    .sort()
  const ids = new Set<string>()
  for (const {
    id,
    files,
    states: { required, notApplicable },
    sizes,
    allowedTokens
  } of register.components) {
    assert.ok(!ids.has(id), `duplicate ${id}`)
    ids.add(id)
    assert.ok(files.length && files.every(file => existsSync(new URL(`../${file}`, import.meta.url))), id)
    assert.deepEqual([...required, ...Object.keys(notApplicable)].sort(), states, id)
    assert.ok(
      Object.values(notApplicable).every(reason => reason.trim()),
      id
    )
    assert.ok(
      allowedTokens.every(key => recorded.has(key)),
      id
    )
    assert.ok(
      Object.values(sizes).every(key => allowedTokens.includes(prefix + key)),
      id
    )
  }
  for (const id of [
    'P1.checkbox-toggle',
    'P2.settings-section',
    'P2.settings-row',
    'P3.icon-button',
    'P3.tooltip',
    'P3.popover',
    'composer.status-row'
  ]) {
    assert.ok(ids.has(id), `missing ${id}`)
  }
})

test('type, spacing, focus, geometry and motion match the approved values', () => {
  for (const [role, size, line, weight] of [
    ['page', 16, 24, 600],
    ['section', 14, 20, 600],
    ['body', 14, 22, 400],
    ['control', 13, 18, 500],
    ['hint', 12, 18, 400]
  ] as const) {
    assert.equal(token(`type-${role}-size`), `max(1px, calc(${size}px + var(--ag-vi-delta)))`)
    assert.equal(
      token(`type-${role}-line`),
      `round(up, calc(var(--ag-vi-type-${role}-size) * ${line} / ${size}), 1px)`
    )
    assert.equal(token(`type-${role}-weight`), String(weight))
  }
  for (const space of [4, 8, 12, 16, 24, 32]) assert.equal(token(`space-${space}`), `${space}px`)
  for (const [key, expected] of Object.entries({
    'type-code-size': '1em',
    'type-code-line': '1lh',
    'type-code-weight': '400',
    'type-tracking': '0',
    'focus-width': '2px',
    'focus-offset': '2px',
    'rule-width': '1px',
    icon: '16px',
    // 28px everywhere by the owner's layout rules of 1 January 2027 (AGENTS.md).
    'icon-seat': '28px',
    'icon-seat-compact': '28px',
    'control-min-height': 'max(var(--ag-vi-space-32), calc(var(--ag-vi-type-body-size) + 18px))',
    'control-padding-inline': 'var(--ag-vi-space-12)',
    'control-icon-gap': 'var(--ag-vi-space-8)',
    'motion-overlay-travel': 'var(--ag-vi-space-4)',
    'motion-immediate': '0ms',
    'motion-hover': '100ms',
    'motion-check': '120ms',
    'motion-overlay-in': '160ms',
    'motion-overlay-out': '100ms',
    'motion-tooltip-delay': '500ms',
    'ease-in': 'cubic-bezier(0.2, 0, 0, 1)',
    'ease-out': 'cubic-bezier(0.4, 0, 1, 1)'
  }))
    assert.equal(token(key), expected, key)
  for (const key of ['hover', 'check', 'overlay-in', 'overlay-out']) {
    assert.equal(token(`motion-${key}`, 'reducedMotionOrForcedColors'), 'var(--ag-vi-motion-immediate)')
  }
  assert.equal(token('motion-overlay-travel', 'reducedMotionOrForcedColors'), '0px')
  assert.equal(token('motion-tooltip-delay', 'reducedMotionOrForcedColors'), '500ms')
})

function rgb(hex: string) {
  assert.match(hex, /^#[0-9a-f]{6}$/i)
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
}
function contrast(a: number[], b: number[]) {
  const luminance = (values: number[]) =>
    values.reduce(
      (sum, v, i) =>
        sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4),
      0
    )
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

test('light and dark text, status, focus, and action combinations meet contrast requirements', () => {
  for (const theme of [undefined, 'dark'] as const) {
    const color = (key: string): number[] => {
      const value = token(key, theme)
      const alias = /^var\(--ag-vi-([\w-]+)\)$/.exec(value)
      return alias ? color(alias[1]) : rgb(value)
    }
    assert.deepEqual(
      ['paper', 'ink', 'quiet', 'plane'].map(key => token(key, theme)),
      theme ? ['#000000', '#ffffff', '#b0b0b0', '#101010'] : ['#ffffff', '#000000', '#505050', '#f5f5f5']
    )
    const verify = (fg: string, bg: string, min: number) => {
      const ratio = contrast(color(fg), color(bg))
      assert.ok(ratio >= min, `${theme ?? 'light'} ${fg}/${bg}: ${ratio.toFixed(2)} < ${min}`)
    }
    for (const surface of ['paper', 'plane']) {
      for (const text of ['ink', 'quiet']) verify(text, surface, 4.5)
      for (const ui of ['focus', 'edge']) verify(ui, surface, 3)
    }
    verify('ink', 'plane', 3)
    verify('paper', 'ink', 3)
    for (const action of ['action', 'action-over', 'action-press']) verify('on-action', action, 4.5)
    for (const status of ['success', 'warning', 'error', 'processing']) {
      for (const role of ['text', 'icon', 'border']) {
        for (const surface of ['paper', 'plane', `status-${status}-surface`]) {
          verify(`status-${status}-${role}`, surface, role === 'text' ? 4.5 : 3)
        }
      }
    }
    for (const [state, share] of [
      ['hover', 6],
      ['press', 12],
      ['selected', 16]
    ] as const) {
      assert.equal(token(`state-${state}-ink-share`, theme), `${share}%`)
      assert.equal(
        token(`state-${state}-surface`, theme)
          .replace(/\s+/g, ' ')
          .replace(/\( | \)/g, m => m.trim()),
        `color-mix(in srgb, var(--ag-vi-ink) var(--ag-vi-state-${state}-ink-share), var(--ag-vi-paper))`
      )
      assert.equal(token(`state-${state}-surface`, 'forcedColors'), 'Canvas')
      const paper = color('paper'),
        ink = color('ink')
      const tint = paper.map((v, i) => v + ((ink[i] - v) * share) / 100)
      for (const fg of ['ink', 'quiet', 'focus', 'edge']) {
        const ratio = contrast(color(fg), tint)
        assert.ok(
          ratio >= (fg === 'ink' || fg === 'quiet' ? 4.5 : 3),
          `${theme ?? 'light'} ${fg}/${state}: ${ratio}`
        )
      }
      // Tint is decorative, not the required shape/check/boundary. See VI.md.
    }
  }
  const legacy = contrast(rgb(token('connect')), rgb('#2c2c2e'))
  assert.equal(legacy.toFixed(2), '4.19', 'known §03 legacy text failure; do not use as body text')
})

// Audit declarations, not selectors, comments, strings, URLs or custom-property names.
const namedColors = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(
    ' '
  )
)
const number = String.raw`[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?`
const fontDimension = new RegExp(
  String.raw`(?<![\w.%-])${number}(?:px|r?em|r?ex|r?cap|r?ch|r?ic|r?lh|(?:[sld]?v)(?:[whib]|min|max)|cqw|cqh|cqi|cqb|cqmin|cqmax|ch|pt|pc|in|cm|mm|q|%)(?![\w-])`,
  'gi'
)
const duration = new RegExp(String.raw`(?<![\w.-])${number}m?s(?![\w-])`, 'gi')
const absoluteFont = /\b(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)\b/gi
const literalColor =
  /(?<![\w-])(?:#[0-9a-f]{8}\b|#[0-9a-f]{6}\b|#[0-9a-f]{4}\b|#[0-9a-f]{3}\b|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|device-cmyk|light-dark)\s*(?=\())/gi

type Counts = Record<string, number>
function literals(css: string): Counts {
  const counts: Counts = {}
  postcss.parse(css).walkDecls(d => {
    const prop = d.prop.toLowerCase()
    const value = d.value
      .toLowerCase()
      .replace(
        /\/\*[\s\S]*?\*\/|url\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|[^)\\])*)\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
        ' '
      )
    function count(kind: string, values: string[]) {
      for (const value of values) {
        const key = `${kind} ${prop} ${value.trim()}`
        counts[key] = (counts[key] ?? 0) + 1
      }
    }
    // Function-based colors count unless their concrete inputs are all sourced from tokens.
    const colorFunctions = Array.from(value.matchAll(literalColor), match => {
      if (match[0].startsWith('#')) return match[0]
      let end = value.indexOf('(', match.index!) + 1
      let depth = 1
      while (end < value.length && depth) {
        if (value[end] === '(') depth++
        if (value[end] === ')') depth--
        end++
      }
      const expression = value.slice(match.index, end)
      return /\d|#[0-9a-f]/i.test(expression.replace(/var\(\s*--[\w-]+\s*\)/g, '')) ? expression : ''
    }).filter(Boolean)
    const names = value.match(/(?<![\w#-])[a-z]+(?![\w-])/g) ?? []
    count('color', [...colorFunctions, ...names.filter(name => namedColors.has(name))])
    count('duration', value.match(duration) ?? [])
    if (prop === 'font' || prop === 'font-size' || /^--.*(?:font|text).*(?:size|type)$/.test(prop)) {
      // A font shorthand can also contain a line height; only audit its size.
      const size = prop === 'font' ? value.split('/')[0] : value
      count('font-size', [...(size.match(fontDimension) ?? []), ...(size.match(absoluteFont) ?? [])])
    }
  })
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}

const cssDebt = JSON.parse(read('tests/vi-css-baseline.json')) as Record<string, Counts>
function stylesheetDebt() {
  const files = ['src/native', 'src/ui'].flatMap(dir =>
    readdirSync(new URL(`../${dir}/`, import.meta.url))
      .filter(name => name.endsWith('.css'))
      .map(name => `${dir}/${name}`)
  )
  return Object.fromEntries(files.map(path => [path, literals(read(path))]))
}

test('stylesheet literal debt cannot increase', () => {
  const additions: string[] = []
  for (const [file, actual] of Object.entries(stylesheetDebt())) {
    for (const [signature, count] of Object.entries(actual)) {
      const ceiling = cssDebt[file]?.[signature] ?? 0
      if (count > ceiling) additions.push(`${file}: ${signature} (${count} > ${ceiling})`)
    }
  }
  assert.deepEqual(additions, [], 'new stylesheet literals; use an approved VI token')
})

test('stylesheet audit picks up literal declarations and skips selectors, URLs and tokens', () => {
  assert.deepEqual(
    literals(`#abcdef { color: var(--ag-vi-ink); background: url('a#ffffff');
    color: rgba(1, 2, 3, .2); border: 1px solid red; transition: opacity .2s linear;
    font: 500 12px/16px sans-serif; font-size: var(--ag-vi-type-body-size, 1rem); }`),
    {
      'color border red': 1,
      'color color rgba(1, 2, 3, .2)': 1,
      'duration transition .2s': 1,
      'font-size font 12px': 1,
      'font-size font-size 1rem': 1
    }
  )
})
