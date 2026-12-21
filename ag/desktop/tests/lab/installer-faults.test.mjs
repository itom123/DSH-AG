// Execute the guard's actual branches with inert registers and synthetic
// Windows results. No native calls, child processes or installation files.
import assert from 'node:assert/strict'
import test from 'node:test'
import { installerEdition } from './installer-editions.mjs'

const personal = installerEdition(false)
const managed = installerEdition(true)
const source = personal.guard
const readKey = arp => 'advapi32::RegOpenKeyExW(p 0x80000001, w "' + arp + '", i 0, i 0x20119, *p.r2)i.r3'
const probeExe = 'kernel32::GetFileAttributesW(w r3)i.r4 ?e'
const tokens = line => line.match(/"[^"]*"|'[^']*'|\S+/g)
const old = 'C:\\Tools\\AG Desktop'
const alias = 'C:\\Tools\\AGDESK~1'

// Only the instructions used by these helpers. Unmodelled instructions and
// API calls fail the test. The external boundary is injected by each case.
function machine({ remove = false, text = source, system, calls = {}, com }) {
  const prefix = remove ? 'un.' : ''
  const r = { $INSTDIR: old, $AGDirs: '0', $AGIncomplete: '0', $SMPROGRAMS: 'menu', $PLUGINSDIR: 'private' }
  const functions = new Map()
  const stack = []
  const access = remove ? '0x80010000' : '0x80000000'
  const share = remove ? '0' : '1'
  assert.ok(text.includes('!insertmacro AGChecks "' + prefix + '" ' + access + ' ' + share))
  text = text.replaceAll('${VERSION}', '0.8.0').replaceAll('${ACCESS}', access).replaceAll('${SHARE}', share)
  for (const [, name, body] of text.matchAll(/^Function (\S+)\r?\n([\s\S]*?)^FunctionEnd/gm)) {
    let active = true
    const ops = []
    for (const input of body.split(/\r?\n/)) {
      const line = input.split(';')[0].trim()
      if (line.startsWith('!if ')) {
        assert.match(line, /^!if "\$\{PREFIX\}" == "(?:un\.)?"$/)
        active = line.endsWith('== "' + prefix + '"')
      } else if (line === '!else') active = !active
      else if (line === '!endif') active = true
      else if (line && active) ops.push(line.replaceAll('${PREFIX}', prefix))
    }
    functions.set(name.replace('${PREFIX}', prefix), ops)
  }
  const value = x => x.replace(/\$(?:R?\d|[A-Za-z]\w*)/g, k => r[k] ?? '')
  const num = x => Number(value(x).replace('${NSIS_MAX_STRLEN}', '1024')) || 0
  let error = false
  function run(name) {
    if (calls[name]) return (error = !!calls[name](r))
    const ops = functions.get(name)
    assert.ok(ops, name)
    let pc = 0
    function jump(label) {
      if (!label || label === '0') return
      if (label.startsWith('+')) pc += Number(label) - 1
      else {
        pc = ops.indexOf(label + ':') + 1
        assert.ok(pc, name + ' ' + label)
      }
    }
    for (let steps = 0; pc < ops.length; steps++) {
      assert.ok(steps < 10000, name)
      const line = ops[pc++]
      if (line.endsWith(':')) continue
      const [op, a, b, c, d, e] = tokens(line).map(x => x.replace(/^["']|["']$/g, '').replaceAll('$\\"', '"'))
      switch (op) {
        case 'StrCpy': {
          const s = value(b)
          const part = d ? s.slice(num(d)) : s
          r[a] = c ? part.slice(0, num(c)) : part
          break
        }
        case 'StrLen':
          r[a] = String(value(b).length)
          break
        case 'IntOp':
          r[a] = String(
            { '+': () => num(b) + num(d), '-': () => num(b) - num(d), '&': () => num(b) & num(d) }[c]()
          )
          break
        case 'IntCmp':
          jump(num(a) === num(b) ? c : num(a) < num(b) ? d : e)
          break
        case 'StrCmp':
        case 'StrCmpS': {
          const str = x => (op === 'StrCmpS' ? value(x) : value(x).toLowerCase())
          jump(str(a) === str(b) ? c : d)
          break
        }
        case 'IfErrors': {
          const failed = error
          error = false
          jump(failed ? a : b)
          break
        }
        case 'SetErrors':
        case 'ClearErrors':
          error = op === 'SetErrors'
          break
        case 'Return':
          return error
        case 'Goto':
          jump(a)
          break
        case 'Call':
          run(a)
          break
        case 'Push':
          stack.push(value(a))
          break
        case 'Pop':
          r[a] = a === '$AGNext' ? stack.pop() : r.last
          break
        case 'System::Call': {
          const api = a.startsWith('*') ? a : a.match(/::(\w+)\(/)[1]
          const result = system(api, r, a)
          for (const [key, val] of Object.entries(result)) r[key] = String(val)
          break
        }
        case 'System::Free':
          break
        case 'FindFirst':
        case 'FindNext':
          r[b] = r.entries.shift()
          error = r[b] === undefined
          break
        case 'FindClose':
          break
        case '!insertmacro':
          assert.equal(a, 'ComHlpr_CreateInProcInstance')
          assert.ok(com)
          r.$2 = '51'
          r.$3 = '0'
          break
        default: {
          const method = op.match(/^\$\{(?:IPersistFile|IShellLink|IUnknown)::(\w+)\}$/)?.[1]
          assert.ok(com && method, line)
          if (method === 'Release') break
          const fields = com(r)
          assert.ok(Object.hasOwn(fields, method), line)
          r.$4 = '0'
          r.$3 = fields[method]
          if (method === 'GetIconLocation') r.$6 = '0'
        }
      }
    }
    return error
  }
  return { r, run, functions }
}

test('each guard expansion defines exactly the local labels its jumps use', () => {
  const skip = { Goto: 0, IfErrors: 0, IfSilent: 0, StrCmp: 2, StrCmpS: 2, IntCmp: 2 }
  for (const [text, remove] of [personal, managed].flatMap(({ guard }) => [
    [guard, false],
    [guard, true]
  ])) {
    const { functions } = machine({ remove, text })
    for (const [name, ops] of functions) {
      if (name.startsWith('un.') !== remove) continue
      const labels = []
      const targets = new Set()
      for (const line of ops) {
        if (line.endsWith(':')) labels.push(line.slice(0, -1))
        const [op, ...args] = tokens(line)
        if (!Object.hasOwn(skip, op)) continue
        for (const target of args.slice(skip[op])) {
          if (!/^(?:0|[+-]\d+)$/.test(target)) targets.add(target)
        }
      }
      assert.deepEqual(labels.sort(), [...targets].sort(), name)
    }
  }
})

test('AGHold still reports rejection after a successful handle close in both expansions', () => {
  for (const remove of [false, true]) {
    const prefix = remove ? 'un.' : ''
    const closed = []
    const { r, run } = machine({
      remove,
      calls: { [prefix + 'AGPlain']: () => true },
      system(api, r) {
        assert.equal(api, 'CloseHandle')
        closed.push(r.$3)
        return { $4: 1 }
      }
    })
    r.$2 = '21'
    assert.equal(run(prefix + 'AGHold'), true)
    assert.deepEqual(closed, ['21'])
  }
})

function route(
  root,
  {
    remove = false,
    fault = '',
    edition = personal,
    text = edition.guard,
    peer = old,
    foreign,
    recheck = false
  } = {}
) {
  const created = []
  const seen = []
  const ids = new Map()
  const dirs = new Set([
    'C:\\',
    'C:\\Tools',
    old,
    alias,
    'D:\\',
    'D:\\Other',
    'C:\\TOOLS~1',
    'C:\\Own',
    'C:\\Copy'
  ])
  const values = new Map([['InstallLocation', foreign]])
  const read = registry(values, fault, '41')
  let changed = false
  let info
  const { r, run } = machine({
    remove,
    text,
    system(api, r, line) {
      const path = r.$0
      switch (api) {
        case 'RegOpenKeyExW':
          assert.equal(line, readKey(edition.peerArp))
          if (fault === 'denied' || (changed && fault === 'late-denied')) return { $3: 5 }
          if (changed && fault === 'lost') return { $3: 2 }
          return { $3: values.get('InstallLocation') === null ? 2 : 0, $2: 41 }
        case 'RegGetValueW':
        case 'RegQueryValueExW':
          assert.equal(r.$1, 'InstallLocation')
          return read(api, r, line)
        case 'RegCloseKey':
          assert.equal(line, 'advapi32::RegCloseKey(p $AGKey)i.r3')
          assert.equal(r.$AGKey, '41')
          return { $3: fault === 'foreign-close' ? 5 : 0 }
        case 'GetDriveTypeW':
          return { $2: 3 }
        case 'GetFullPathNameW':
          return { $2: r.$R0, $3: r.$R0.length }
        case 'GetFileAttributesW':
          if (line === probeExe) {
            assert.equal(r.$3, path + '\\' + edition.peer + '.exe')
            if (fault === 'mixed:' + path || (changed && fault === 'late-exe')) return { $4: 32, last: 0 }
            return { $4: -1, last: fault === 'denied-exe' ? 5 : fault === 'lost-parent' ? 3 : 2 }
          }
          assert.equal(line, 'kernel32::GetFileAttributesW(w r0)i.r2 ?e')
          return { $2: dirs.has(path) ? 16 : -1, last: 2 }
        case 'CreateDirectoryW':
          if (dirs.has(path)) return { $2: 0 }
          created.push(path)
          dirs.add(path)
          return { $2: 7 }
        case 'CreateFileW':
          return { $2: dirs.has(path) ? path : -1 }
        case 'GetFileInformationByHandle':
          return { $3: 7 }
        case '*$AGInfo(i.r3)':
          return { $3: 16 }
        case 'GetFileInformationByHandleEx': {
          seen.push(r.$2)
          const key = r.$2.replace(alias, old)
          if (!ids.has(key)) ids.set(key, ids.size + 1)
          info = changed && fault === 'late-id' && path === foreign ? 1234 : ids.get(key)
          return { $3: fault === 'id:' + path ? 0 : 7 }
        }
        case '*$AGInfo(i.r3, i.r4, i.r5, i.r6, i.r7, i.r8)':
          return {
            $3: 0,
            $4: fault === 'volume' ? 0 : 1,
            $5: 0,
            $6: 0,
            $7: 0,
            $8: fault === 'zero:' + path ? 0 : info
          }
        case 'GetFinalPathNameByHandleW': {
          // Deliberately retain a different alias spelling to isolate the ID check.
          const absolute = r.$2.replace('C:\\TOOLS~1', 'C:\\Tools').replace('D:\\', old + '\\below\\')
          return { $4: absolute, $5: fault === 'name:' + path ? 0 : absolute.length }
        }
        case '*(p $AGDirs, p r2)p.r3':
          return { $3: 10 }
        case 'CloseHandle':
          return { $4: 7 }
        default:
          assert.fail(api)
      }
    }
  })
  r.$INSTDIR = root
  r.$LOCALAPPDATA = 'C:\\Local'
  r.$0 = peer
  const prefix = remove ? 'un.' : ''
  let refused = peer !== null && run(prefix + 'AGDisjoint')
  if (!refused && foreign !== undefined) refused = run(prefix + 'AGPinForeign')
  if (!refused) refused = run(prefix + 'AGRoot')
  if (recheck && !refused) {
    r.$AGKey = remove ? '31' : ''
    r.$AGFiles = '1'
    assert.equal(run(prefix + 'AGCheckForeign'), false)
    changed = true
    if (fault === 'late-root') values.set('InstallLocation', 'C:\\Other')
    refused = run(prefix + 'AGCheckForeign')
    assert.equal(r.$AGKey, remove ? '31' : '')
  }
  return { refused, created, seen }
}

test('opposite ARP is read-only and both physical roots stay disjoint on install and removal', () => {
  for (const [edition, remove] of [personal, managed].flatMap(item => [
    [item, false],
    [item, true]
  ])) {
    const options = { edition, remove, peer: null, foreign: old }
    for (const root of [old, old + '\\nested', alias, 'C:\\TOOLS~1', 'D:\\Other']) {
      const result = route(root, options)
      assert.ok(result.refused, root)
      assert.deepEqual(result.created, [])
    }
    const reserved = 'C:\\Local\\Programs\\' + edition.peer
    assert.ok(route(reserved, { ...options, foreign: null }).refused)
    assert.ok(route(alias, { ...options, peer: 'C:\\Own' }).refused)
    assert.ok(route('C:\\Own', { ...options, peer: 'C:\\Own' }).refused)
    const separate = remove ? 'C:\\Copy' : 'C:\\New'
    assert.equal(route(separate, { ...options, peer: 'C:\\Own', recheck: true }).refused, false)
    for (const fault of ['denied', 'foreign-close', 'size:InstallLocation', 'type:InstallLocation'])
      assert.ok(route(separate, { ...options, fault }).refused, fault)
    for (const fault of ['mixed:C:\\Tools', 'lost-parent', 'denied-exe'])
      assert.ok(route(remove ? old : old + ' 2', { ...options, foreign: null, fault }).refused, fault)
    for (const fault of ['late-root', 'late-denied', 'late-exe', 'lost', ...(remove ? ['late-id'] : [])])
      assert.ok(route(separate, { ...options, fault, recheck: true }).refused, fault)
    assert.ok(route(separate, { ...options, foreign: null, fault: 'late-root', recheck: true }).refused)
  }
})

test('identity checks cover an 8.3 ancestor before the first missing parent and a private uninstall root', () => {
  const nested = alias + '\\missing\\trial'
  for (const result of [route(nested), route(alias, { remove: true })]) {
    assert.equal(result.refused, true)
    assert.deepEqual(result.created, [])
    assert.deepEqual(result.seen, [old, 'C:\\', 'C:\\Tools', alias])
  }
  const text = source.replace('StrCmp $3 $AGOtherId bad', '')
  assert.deepEqual(route(nested, { text }).created, [alias + '\\missing', nested])
  assert.equal(route(alias, { remove: true, text }).refused, false)
})

test('ambiguous ID, mapped drive under the app and inverse overlap fail closed while siblings work', () => {
  for (const fault of ['volume', 'id:' + old, 'zero:' + old, 'id:C:\\Tools', 'name:C:\\Tools']) {
    const result = route(old + ' 2', { fault })
    assert.ok(result.refused)
    assert.deepEqual(result.created, [])
  }
  const mapped = route('D:\\missing\\trial')
  assert.ok(mapped.refused)
  assert.deepEqual(mapped.created, [])
  assert.ok(route('C:\\TOOLS~1', { remove: true }).refused)
  assert.equal(route(old + ' 2').refused, false)
  assert.deepEqual(route(old + ' 2').created, [old + ' 2'])
})

// In System::Call a dot after an explicit input skips the output slot.
function lengthOutput(line, suffix, output) {
  if (line.endsWith(suffix.replace(' r', '.r'))) return {}
  assert.ok(line.endsWith(suffix), line)
  return output
}

// Registry substitutes insist on the held key and precise byte lengths.
function registry(values, fault = '', key = '31') {
  const types = new Map()
  let stamp = 100
  return (api, r, line) => {
    assert.match(line, /\(p \$AGKey,/)
    assert.equal(r.$AGKey, key)
    const name = r.$1
    const data = values.get(name)
    const flag = name?.startsWith('No')
    const type = fault === 'type:' + name ? 2 : (types.get(name) ?? (flag ? 4 : 1))
    const size = flag ? 4 : 2 * (1 + (data?.length ?? 0))
    switch (api) {
      case 'RegSetValueExW': {
        if (name === 'Publisher' && fault === 'foreign') {
          values.set('DisplayName', 'other')
          return { $2: 5 }
        }
        if (name === 'Publisher' && ['deny-key', 'partial'].includes(fault)) return { $2: 5 }
        const str = line.includes('i 1, w r0, i r5')
        if (str) assert.equal(+r.$5, 2 * (1 + r.$0.length))
        else assert.match(line, /i 4, \*i 1, i 4/)
        types.set(name, str ? 1 : 4)
        values.set(name, str ? r.$0 : '1')
        stamp++
        return { $2: 0 }
      }
      case 'RegGetValueW':
        if (fault === 'during-read' && name === 'Publisher') stamp++
        return {
          $2: data === undefined ? 2 : 0,
          $3: type,
          $0: data,
          ...lengthOutput(line, 'i 0x10000002, *i.r3, w.r0, *i 2048 r4)i.r2', { $4: size })
        }
      case 'RegQueryValueExW': {
        const result = { $2: fault === 'denied:' + name ? 5 : 0, $3: type }
        const count = { $4: fault === 'size:' + name ? size - 2 : size }
        if (flag) return { ...result, $0: data, ...lengthOutput(line, '*i.r3, *i.r0, *i 4 r4)i.r2', count) }
        assert.ok(line.endsWith('*i.r3, p 0, *i.r4)i.r2'), line)
        return { ...result, ...count }
      }
      case 'RegQueryInfoKeyW':
        return { $3: 0, $4: 0, $5: values.size, $6: stamp }
      default:
        assert.fail(api)
    }
  }
}

test('System::Call returns the hash, string and DWORD byte counts', () => {
  const values = new Map([
    ['DisplayName', 'AG_>'],
    ['NoModify', '1']
  ])
  for (const [name, key, operand] of [
    ['AGDigest', '', '*i 32 r6'],
    ['AGReadString', 'DisplayName', '*i 2048 r4'],
    ['AGReadFlag', 'NoModify', '*i 4 r4']
  ]) {
    function check(text, short = false) {
      const read = registry(values, short ? 'size:' + key : '')
      const { r, run } = machine({
        text,
        system(api, r, line) {
          switch (api) {
            case 'CryptCreateHash':
              return { $4: 7, $5: 1 }
            case 'ReadFile':
              assert.ok(line.endsWith('*i.r6, p 0)i.r5'), line)
              return { $6: 0, $5: 1 }
            case 'CryptGetHashParam':
              return { $5: 1, ...lengthOutput(line, '*i 32 r6, i 0)i.r5', { $6: short ? 31 : 32 }) }
            case 'CryptBinaryToStringW':
              assert.ok(line.endsWith('w.r3, *i 65)i.r5'), line)
              return { $3: 'digest', $5: 1 }
            case 'CryptDestroyHash':
              return { $5: 1 }
            default:
              return read(api, r, line)
          }
        }
      })
      Object.assign(r, { $AGKey: '31', $1: key, $4: '0' })
      return run(name)
    }
    assert.equal(check(source), false, name)
    assert.equal(check(source, true), true, name)
    assert.equal(check(source.replace(operand, operand.replace(' r', '.r'))), true, name)
  }
})

function publish(fault = '', text, edition = personal) {
  const shell = {
    values: new Map()
  }
  const handle = registry(shell.values, fault)
  const marked = []
  const closed = []
  let link = fault === 'competing' ? 'foreign' : null
  let reserved = false
  const { r, run } = machine({
    text: text ?? edition.guard,
    calls: {
      AGPath() {},
      AGDigest(r) {
        if (r.$2 === '21' && ['readback', 'deny-link'].includes(fault)) return true
        r.$3 = r.$2 === '21' && fault === 'corrupt' ? 'changed' : 'digest'
      }
    },
    system(api, r, line) {
      switch (api) {
        case 'CreateFileW':
          if (r.$0 === 'private\\' + edition.name + '.lnk') return { $2: 20 }
          assert.equal(r.$0, 'menu\\' + edition.name + '.lnk')
          assert.match(line, /0xc0010000, i 0, p 0, i 1, i 0x00200000/)
          if (link) return { $2: -1 }
          link = 'created'
          return { $2: 21 }
        case 'GetFileInformationByHandle':
          return { $3: 7 }
        case '*$AGInfo(i.r3, i, i, i, i, i, i, i, i, i, i.r4)':
          return { $3: 32, $4: 1 }
        case 'GetFileSize':
          return { $R4: 80, $4: 0 }
        case 'SetFilePointer':
          return { $3: 0 }
        case 'ReadFile':
          return { $3: 7, $4: 80 }
        case 'WriteFile':
          assert.equal(r.$2, '21')
          return { $3: 7, $4: fault === 'short' ? 60 : 80 }
        case 'SetFileInformationByHandle':
          assert.match(line, /\(p \$AGLink, i 4, \*i 1, i 1\)/)
          marked.push(r.$AGLink)
          return { $4: fault === 'deny-link' ? 0 : 7 }
        case 'CloseHandle':
          closed.push(r.$3)
          if (marked.includes(r.$3) && fault !== 'deny-link') link = null
          return { $4: 7 }
        case 'GetFileAttributesW':
          return { $4: link ? 32 : -1, last: 2 }
        case 'RegCreateKeyExW':
          assert.equal(
            line,
            'advapi32::RegCreateKeyExW(p 0x80000001, w "' +
              edition.arp +
              '", i 0, p 0, i 0, i 0x3011f, p 0, *p.r2, *i.r4)i.r3'
          )
          reserved = true
          return { $3: 0, $2: 31, $4: fault === 'existing' ? 2 : 1 }
        case 'RegGetValueW':
        case 'RegQueryValueExW':
        case 'RegSetValueExW':
        case 'RegQueryInfoKeyW':
          return handle(api, r, line)
        case 'NtDeleteKey':
          assert.match(line, /NtDeleteKey\(p \$AGKey\)/)
          assert.equal(r.$AGKey, '31')
          if (fault === 'deny-key') return { $0: 5 }
          shell.values.clear()
          reserved = false
          return { $0: 0 }
        case 'RegCloseKey':
          return { $3: 0 }
        default:
          assert.fail(api)
      }
    }
  })
  r.$INSTDIR = 'C:\\Tools\\' + edition.name
  const failed = run('AGRegister')
  return { failed, incomplete: r.$AGIncomplete === '1', link, marked, closed, reserved, values: shell.values }
}

test('readback denial, corrupt or short writes undo only the exclusive link, before ARP', () => {
  const good = publish()
  assert.equal(good.failed, false)
  assert.equal(good.values.size, 8)
  assert.equal(good.link, 'created')
  assert.deepEqual(good.marked, [])
  for (const fault of ['readback', 'corrupt', 'short']) {
    const p = publish(fault)
    assert.ok(p.failed && !p.incomplete && !p.reserved)
    assert.equal(p.link, null)
    assert.deepEqual(p.marked, ['21'])
    assert.deepEqual(p.closed, ['20', '21'])
  }
  const race = publish('competing')
  assert.ok(race.failed && !race.reserved)
  assert.deepEqual(race.marked, [])
  assert.equal(race.link, 'foreign')
  const text = source.replace('Call AGCreateLink\n  IfErrors undoLink', 'Call AGCreateLink\n  IfErrors bad')
  assert.equal(publish('readback', text).link, 'created')
})

test('rollback checks partial ownership and reports foreign writes or denied cleanup', () => {
  const p = publish('partial')
  assert.ok(p.failed && !p.incomplete && !p.reserved && !p.link)
  const race = publish('existing')
  assert.ok(race.failed && race.reserved && !race.link)
  const foreign = publish('foreign')
  assert.ok(foreign.failed && foreign.incomplete && foreign.reserved)
  assert.equal(foreign.values.get('DisplayName'), 'other')
  const denied = publish('deny-key')
  assert.ok(denied.failed && denied.incomplete && denied.reserved && !denied.link)
  const link = publish('deny-link')
  assert.ok(link.failed && link.incomplete && !link.reserved && link.link)
  const text = source.replace('rollback:\n  Call AGRecord\n  IfErrors incomplete', 'rollback:')
  assert.equal(publish('foreign', text).reserved, false)
})

function registeredCheck(edition, values, fault = '', text = edition.guard) {
  const handle = registry(values, fault)
  const { r, run } = machine({
    remove: true,
    text,
    system(api, r, line) {
      if (api === 'RegOpenKeyExW') {
        assert.equal(line, readKey(edition.peerArp))
        return { $3: fault === 'other-denied' ? 5 : 2 }
      }
      if (api === 'GetFileAttributesW') {
        assert.equal(line, probeExe)
        assert.equal(r.$3, r.$INSTDIR + '\\' + edition.peer + '.exe')
        return { $4: fault === 'other-exe' ? 32 : -1, last: 2 }
      }
      assert.ok(['RegQueryInfoKeyW', 'RegGetValueW', 'RegQueryValueExW'].includes(api), api)
      return handle(api, r, line)
    }
  })
  Object.assign(r, {
    $INSTDIR: 'C:\\Tools\\' + edition.name,
    $AGKey: '31',
    $AGWritten: '8',
    $AGRegistered: '1',
    $AGFiles: '1'
  })
  return run('un.AGRevalidate')
}

test('all registration types, exact byte counts and concurrent writes gate deletion', () => {
  const values = publish().values
  assert.equal(values.get('DisplayName'), 'AG_>')
  assert.equal(values.get('UninstallString'), '"' + old + '\\Uninstall.exe"')
  const check = (fault, text) => registeredCheck(personal, values, fault, text)
  assert.equal(check(), false)
  for (const name of values.keys()) {
    for (const kind of ['type', 'size', 'denied']) assert.ok(check(kind + ':' + name), name)
    const refused = publish('type:' + name)
    assert.ok(refused.failed && refused.incomplete && refused.reserved)
  }
  assert.ok(check('during-read'))
  assert.equal(check('during-read', source.replace('StrCmpS $6 $AGStamp ok bad', 'Goto ok')), false)
  assert.equal(check('type:DisplayName', source.replaceAll('StrCmp $3 1 0 bad', '')), false)
})

test('both public registrations require their own exact name, icon, key and clean opposite lookup', () => {
  for (const edition of [personal, managed]) {
    const record = publish('', undefined, edition)
    assert.equal(record.failed, false)
    assert.equal(record.values.size, 8)
    assert.equal(record.values.get('DisplayName'), edition.display)
    const root = 'C:\\Tools\\' + edition.name
    assert.equal(record.values.get('DisplayIcon'), root + '\\' + edition.name + '.exe')
    assert.equal(registeredCheck(edition, record.values), false)
    for (const fault of ['other-denied', 'other-exe', 'size:DisplayIcon', 'during-read'])
      assert.ok(registeredCheck(edition, record.values, fault), fault)
    const other = edition === personal ? managed : personal
    for (const [key, value] of [
      ['DisplayName', other.display],
      ['DisplayIcon', root + '\\' + other.name + '.exe']
    ])
      assert.ok(registeredCheck(edition, new Map(record.values).set(key, value)), key)
  }
})

// A byte-for-byte replacement between COM and the exclusive reservation
// still has a different identity. Changed bytes on the same object also fail.
function reserveLink(fault, text) {
  let reads = 0
  const closed = []
  const { r, run } = machine({
    remove: true,
    text,
    calls: {
      'un.AGShortcut'() {
        assert.deepEqual(closed, [])
        return fault === 'com'
      },
      'un.AGDigest'(r) {
        r.$3 = fault === 'bytes' && reads === 2 ? 'other' : 'digest'
      }
    },
    system(api, r) {
      switch (api) {
        case 'CreateFileW':
          return { $2: ++reads }
        case 'GetFileInformationByHandle':
        case 'GetFileInformationByHandleEx':
          return { $3: 7 }
        case '*$AGInfo(i.r3, i, i, i, i, i, i, i, i, i, i.r4)':
          return { $3: 32, $4: fault === 'hardlink' ? 2 : 1 }
        case '*$AGInfo(i.r3, i.r4, i.r5, i.r6, i.r7, i.r8)':
          return { $3: 18, $4: 1, $5: 21, $6: 0, $7: 0, $8: fault === 'swap' ? reads : 1 }
        case 'CloseHandle':
          closed.push(r.$3)
          return { $4: 7 }
        case '*(p $AGFiles, p r2)p.r3':
          return { $3: 42 }
        default:
          assert.fail(api)
      }
    }
  })
  r.$0 = 'menu\\AG Desktop.lnk'
  r.$AGFiles = '0'
  const refused = run('un.AGLinkReference') || run('un.AGFile')
  return { refused, held: r.$AGFiles !== '0', closed }
}

test('uninstall refuses an unverified, relinked or changed shortcut before marking files', () => {
  assert.deepEqual(reserveLink(''), { refused: false, held: true, closed: ['1'] })
  for (const fault of ['com', 'swap', 'bytes', 'hardlink']) {
    const p = reserveLink(fault)
    assert.ok(p.refused && !p.held, fault)
    assert.deepEqual(p.closed, ['swap', 'bytes'].includes(fault) ? ['1', '2'] : ['1'])
  }
  const text = source.replace('StrCmp $3 $AGLinkId 0 close', '')
  assert.equal(reserveLink('swap', text).held, true)
})

// Run the actual ownership and revalidation branches. Directory traversal
// has separate alias tests above. Only a complete public record can acquire
// the second, exclusive link reservation.
function inspectCopy({
  root = old,
  absent = false,
  legacy = false,
  fault = '',
  late = '',
  edition = personal,
  text = edition.guard,
  registered = false
} = {}) {
  const link = 'menu\\' + edition.name + '.lnk'
  const target = root + '\\' + edition.name + '.exe'
  const foreign = root + '\\' + edition.peer + '.exe'
  const publicRecord = registered && registry(publish('', undefined, edition).values)
  const open = new Map()
  let heldLink
  let keyHeld = false
  let opens = 0
  let serial = 10
  let changed = false
  const { r, run } = machine({
    remove: true,
    text,
    calls: {
      'un.AGPath'(r) {
        if (r.$R1 === '2') r.$AGOtherId = 'pinned'
        return r.$R1 === '2' && fault === 'reparse-root'
      },
      'un.AGDigest'(r) {
        assert.equal(open.get(r.$2), link)
        r.$3 = changed && late === 'bytes' ? 'edited' : 'original'
      }
    },
    com(r) {
      assert.equal(r.$0, link)
      assert.ok([...open.values()].includes(link))
      const path = changed && late === 'target' ? 'C:\\Changed.exe' : target
      return {
        QueryInterface: '52',
        Load: '',
        GetPath: fault === 'unknown' ? '' : fault === 'foreign' ? foreign : path,
        GetArguments: fault === 'args' ? 'other' : '',
        GetDescription: legacy ? '' : 'AG_>',
        GetWorkingDirectory: fault === 'working' ? 'C:\\Moved' : root,
        GetIconLocation: legacy ? '' : fault === 'foreign-icon' ? foreign : target,
        GetShowCmd: '1'
      }
    },
    system(api, r, line) {
      const isLink = open.get(r.$2) === link
      switch (api) {
        case 'RegOpenKeyExW':
          if (line === readKey(edition.peerArp)) return { $3: fault === 'other-denied' ? 5 : 2 }
          if (registered) {
            assert.equal(keyHeld, false)
            const check = readKey(edition.arp)
            assert.equal(line, opens++ === 0 ? check : check.replace('0x20119', '0x30119'))
            keyHeld = true
            return { $3: 0, $2: 31 }
          }
          assert.equal(line, readKey(edition.arp))
          return { $3: fault === 'registry' ? 5 : 2 }
        case 'RegCloseKey':
          assert.ok(registered && keyHeld)
          assert.equal(r.$AGKey, '31')
          keyHeld = false
          return { $3: 0 }
        case 'RegGetValueW':
        case 'RegQueryValueExW':
        case 'RegQueryInfoKeyW':
          assert.ok(registered && keyHeld)
          return publicRecord(api, r, line)
        case 'GetFileAttributesW':
          if (registered) {
            assert.equal(line, probeExe)
            assert.equal(r.$3, foreign)
            return { $4: fault === 'mixed' ? 32 : -1, last: 2 }
          }
          assert.equal(r.$0, link)
          if (fault === 'lookup') return { $2: -1, last: 3 }
          return { $2: absent && !(changed && late === 'arrival') ? -1 : 32, last: 2 }
        case 'CreateFileW':
          if (registered && serial === 11) {
            assert.equal(r.$0, link)
            assert.equal(open.size, 0)
            assert.match(line, /i 0x80010000, i 0, p 0, i 3, i 0x00200000/)
          } else assert.match(line, /i 0x80000000, i 1, p 0, i 3, i 0x00200000/)
          assert.ok([link, target].includes(r.$0))
          if (r.$0 === target && fault === 'missing') return { $2: -1 }
          open.set(String(++serial), r.$0)
          return { $2: serial }
        case '*(p $AGFiles, p r2)p.r3':
          assert.ok(registered && isLink && keyHeld)
          assert.equal(r.$AGFiles, '0')
          heldLink = r.$2
          return { $3: 42 }
        case '*$AGFiles(p.r2, p.r3)':
          assert.ok(registered && heldLink)
          assert.equal(r.$AGFiles, '42')
          return { $2: 0, $3: heldLink }
        case 'GetFileInformationByHandle':
        case 'GetFileInformationByHandleEx':
          assert.ok(open.has(r.$2))
          return { $3: 1 }
        case '*$AGInfo(i.r3, i, i, i, i, i, i, i, i, i, i.r4)':
          return { $3: fault === (isLink ? 'link' : 'exe') ? 1024 : 32, $4: fault === 'hardlink' ? 2 : 1 }
        case '*$AGInfo(i.r3, i.r4, i.r5, i.r6, i.r7, i.r8)':
          return {
            $3: 1,
            $4: 0,
            $5: isLink ? 1 : 2,
            $6: 0,
            $7: 0,
            $8: changed && late === (isLink ? 'link-id' : 'exe-id') ? 2 : 1
          }
        case 'GetFileSize':
          return { $3: fault === 'empty' ? 0 : 80, $4: 0 }
        case 'CoInitialize':
          return { $2: 0 }
        case 'CoUninitialize':
          return {}
        case 'CloseHandle':
          assert.ok(open.delete(r.$3))
          return { $4: 1 }
        default:
          assert.fail(api)
      }
    }
  })
  r.$INSTDIR = 'C:\\Tools\\' + edition.name
  r.$AGFiles = '0'
  const refused = run('un.AGOwnership') || run('un.AGRoot') || run('un.AGRevalidate')
  if (!refused) {
    assert.equal(r.$AGLinkId ?? '', '')
    assert.equal(open.size, registered ? 1 : absent ? 0 : 2)
    assert.equal(opens, registered ? 2 : 0)
    assert.equal(r.$AGRegistered, registered ? '1' : '0')
  }
  changed = true
  const stopped = refused || run('un.AGRevalidate')
  if (!refused) run('un.AGConfirmPrivate')
  if (registered) run('un.AGCloseKey')
  run('un.AGFinish')
  assert.equal(keyHeld, false)
  assert.equal(open.size, 0)
  assert.equal(r.$AGFiles, '0')
  return { refused, stopped, incomplete: r.$AGIncomplete === '1' }
}

const privateCopy = options => inspectCopy(options)

test('public uninstall reserves only the current edition link after full record and COM validation', () => {
  for (const edition of [personal, managed]) {
    const options = { edition, root: 'C:\\Tools\\' + edition.name, registered: true }
    assert.deepEqual(inspectCopy(options), { refused: false, stopped: false, incomplete: false })
    assert.ok(inspectCopy({ ...options, legacy: true }).refused)
    for (const fault of ['foreign', 'foreign-icon', 'other-denied', 'mixed', 'working', 'args', 'hardlink'])
      assert.ok(inspectCopy({ ...options, fault }).refused, fault)
  }
})

test('an absent key grants no right to remove a matching or ambiguous published link', () => {
  const other = 'C:\\Other'
  assert.ok(privateCopy().refused)
  for (const root of [old.toUpperCase(), 'C:\\Tools', old + '\\nested'])
    assert.ok(privateCopy({ root }).refused)
  for (const fault of [
    'registry',
    'lookup',
    'unknown',
    'args',
    'working',
    'missing',
    'reparse-root',
    'link',
    'exe',
    'hardlink',
    'empty'
  ])
    assert.ok(privateCopy({ root: other, fault }).refused, fault)
  for (const options of [{ absent: true }, { root: other }, { root: other, legacy: true }])
    assert.deepEqual(privateCopy(options), { refused: false, stopped: false, incomplete: false })
})

test('private checks retain read-only pins and reject late arrivals, replacement and retargeting', () => {
  for (const late of ['arrival', 'bytes', 'link-id', 'exe-id', 'target']) {
    const options = { root: 'C:\\Other', absent: late === 'arrival', late }
    assert.deepEqual(privateCopy(options), { refused: false, stopped: true, incomplete: true }, late)
  }
  const text = source.replace('StrCmpS "$AGLinkId/$1" $AGPeerLink 0 close', '')
  assert.equal(privateCopy({ root: 'C:\\Other', late: 'link-id', text }).stopped, false)
})

test('only personal 0.7.1 may omit shortcut metadata, never the pre-guard managed peer', () => {
  for (const edition of [personal, managed]) {
    const options = { edition, root: 'C:\\Other' }
    assert.deepEqual(privateCopy(options), { refused: false, stopped: false, incomplete: false })
    assert.equal(privateCopy({ ...options, legacy: true }).refused, edition === managed)
    for (const fault of ['foreign', 'foreign-icon', 'other-denied', 'missing', 'empty'])
      assert.ok(privateCopy({ ...options, fault }).refused, fault)
    for (const late of ['bytes', 'link-id', 'exe-id', 'target'])
      assert.deepEqual(privateCopy({ ...options, late }), { refused: false, stopped: true, incomplete: true })
  }
})

function cleanup(fault, text) {
  const closed = []
  const marks = []
  const previous = new Map([
    ['2', '1'],
    ['1', '0']
  ])
  const { r, run } = machine({
    remove: true,
    text,
    system(api, r) {
      switch (api) {
        case '*$AGDirs(p, p.r3)':
          return { $3: r.$AGDirs }
        case '*$AGDirs(p.r2, p.r3)':
          return { $2: previous.get(r.$AGDirs), $3: r.$AGDirs }
        case '*$AGDirs(p $AGKept, p r3)':
          previous.set(r.$AGDirs, r.$AGKept)
          return {}
        case '*$AGFiles(p.r2, p.r3)':
          return { $2: Number(r.$AGFiles) - 1, $3: r.$AGFiles }
        case '*$1(p.r1, p.r2)':
          return { $1: Number(r.$1) - 1, $2: r.$1 }
        case 'SetFileInformationByHandle':
          if (r.$AGFiles !== '0') {
            marks.push([r.$2, r.$0])
            return { $3: fault === 'reset' && r.$2 === '2' && r.$0 === '0' ? 0 : 7 }
          }
          if (r.$3 === '2') {
            if (fault === 'prune') return { $4: 0, last: 5 }
            if (['personal', 'empty'].includes(fault)) return { $4: 0, last: 145 }
          }
          if (fault === 'personal') return { $4: 0, last: 145 }
          return { $4: 7, last: 5 }
        case 'CloseHandle':
          closed.push(r.$3)
          return { $4: fault === 'close' && r.$3 === '2' ? 0 : 7 }
        case 'GetFileAttributesW':
          return { $4: fault === 'pending' ? 16 : -1, last: 2 }
        default:
          assert.fail(api)
      }
    }
  })
  r.$AGFiles = '3'
  r.$0 = '1'
  run('un.AGDisposition')
  r.$0 = '0'
  run('un.AGDisposition')
  run('un.AGCloseFiles')
  r.$AGDirs = '2'
  r.$AGKept = '0'
  for (const path of ['root\\nested', 'root']) {
    r.$0 = path
    r.entries = ['.', '..', ...(fault === 'personal' ? ['notes'] : [])]
    run('un.AGPruneFolder')
  }
  if (fault === 'personal') {
    // The two retained nodes are now linked in forward order.
    assert.equal(r.$AGKept, '1')
    assert.deepEqual(closed, ['3', '2', '1'])
    run('un.AGReleaseKept')
  }
  return { incomplete: r.$AGIncomplete === '1', closed, marks }
}

test('the mutable diagnostic has one exclusive open and only a missing leaf is optional', () => {
  for (const last of [2, 3, 5, 32]) {
    let opens = 0
    const { run } = machine({
      remove: true,
      system(api, r, line) {
        assert.equal(api, 'CreateFileW')
        assert.match(line, /0x80010000, i 0, p 0, i 3, i 0x00200000, p 0\)p\.r2 \?e/)
        opens++
        return { $2: -1, last }
      }
    })
    assert.equal(run('un.AGDiagnostic'), last !== 2)
    assert.equal(opens, 1)
  }
})

test('absence requires error 2, quiet retained names and an absent registered link', () => {
  for (const fault of ['', 'missing-parent', 'denied', 'watch', 'poll', 'changed', 'close', 'link']) {
    const called = []
    const { r, run } = machine({
      remove: true,
      system(api, r, line) {
        called.push(api)
        if (api === 'FindFirstChangeNotificationW') {
          assert.equal(r.$0, old)
          assert.match(line, /\(w r0, i 1, i 3\)/)
          return { $2: fault === 'watch' ? -1 : 71 }
        }
        if (api === 'WaitForSingleObject') {
          assert.match(line, /\(p \$AGChanges, i 0\)/)
          return { $2: fault === 'changed' ? 0 : fault === 'poll' ? -1 : 258 }
        }
        if (api === 'FindCloseChangeNotification') return { $3: fault === 'close' ? 0 : 1 }
        assert.equal(api, 'GetFileAttributesW')
        return {
          $4: fault === 'link' ? 32 : -1,
          last: fault === 'missing-parent' ? 3 : fault === 'denied' ? 5 : 2
        }
      }
    })
    r.$AGNext = old
    r.$AGRegistered = '1'
    run('un.AGWatchRetained')
    run('un.AGConfirmNames')
    assert.equal(r.$AGIncomplete, fault ? '1' : '0', fault)
    assert.equal(called.includes('FindCloseChangeNotification'), fault !== 'watch')
    assert.equal(r.$0, 'menu\\AG Desktop.lnk')
  }
})

test('only genuine nonempty directories are retained successfully and every close/reset is attempted', () => {
  for (const fault of ['', 'personal', 'empty', 'prune', 'close', 'pending', 'reset']) {
    const p = cleanup(fault)
    assert.equal(p.incomplete, !['', 'personal'].includes(fault), fault)
    assert.deepEqual(p.closed, ['3', '2', '1', ...(fault === 'personal' ? ['1', '2'] : ['2', '1'])])
    assert.deepEqual(p.marks.slice(-3), [
      ['3', '0'],
      ['2', '0'],
      ['1', '0']
    ])
  }
  const text = source.replace(
    'StrCmp $5 145 0 failed',
    'StrCmp $5 145 0 ignored\n  Goto probe\n  ignored:\n  Call un.AGPopFolder\n  Return\n  probe:'
  )
  assert.equal(cleanup('prune', text).incomplete, false)
})
