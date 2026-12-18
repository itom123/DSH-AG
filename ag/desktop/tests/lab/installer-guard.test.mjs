// Direct node invocation only. Interpret the two real sections and generated
// file instructions. Model Win32/NSIS primitives in memory, never launch them.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import test from 'node:test'
import { diagnostic, installFolderLimit, installerPlan, required } from '../../scripts/installer-plan.mjs'
import { installerEdition } from './installer-editions.mjs'

const source = name => readFileSync(new URL('../../scripts/' + name, import.meta.url), 'utf8')
const { setup, guard } = installerEdition(false)
const managed = installerEdition(true)
const digest = value => createHash('sha256').update(value).digest('hex')
const file = name => ({ name, sha256: digest(name) })
const dir = name => ({ name, sha256: null })
const later = 'resources\\' + 'z'.repeat(182)
const parents = diagnostic.split('\\').slice(0, -1)
const folders = parents.map((_, i) => parents.slice(0, i + 1).join('\\'))
const plan = installerPlan([...folders.map(dir), ...required.map(file), file(later)])
const employeePlan = installerPlan(
  [...folders.map(dir), file('AG Desktop Managed.exe'), ...required.slice(1).map(file), file(later)],
  true
)
const recovery = 'Uninstall.exe'
const link = 'menu\\AG Desktop.lnk'
const target = 'C:\\Test\\AG'
const installed = () => new Map([...plan.files, [recovery, digest(recovery)]])
const old = () => ({ root: target, version: '0.7.1', link: 'legacy' })

test('UTF-16 budget uses the tighter measured file or directory depth and never exceeds 66', () => {
  assert.equal(later.length, 192)
  assert.equal(plan.maxFolder, 66)
  assert.equal(installerPlan([file('x')]).maxFolder, 66)
  assert.equal(installerPlan([file(later.replace('resources\\', '1234567890') + '🌍')]).maxFolder, 64)
  assert.equal(installerPlan([dir('d'.repeat(182)), file('x')]).maxFolder, 64)
  assert.throws(() => installerPlan([file('x'.repeat(255))]))
  const smoke = source('smoke.mjs')
  assert.match(smoke, /smokeLimit\(stage\)[\s\S]*?directory\.length <= limit[\s\S]*?await installer\(setup,/)
  for (const size of [40, 41, 42]) {
    const base = 'C:\\' + 'x'.repeat(size - 3)
    const dest = win32.join(base, 'AG-Install-XXXXXX', 'payload')
    assert.equal(dest.length <= installFolderLimit(later.length, folders.at(-1).length), size === 40)
  }
})

test('reject ambiguous names, script injection, linked or diagnostic substitutes and incomplete lists', () => {
  for (const name of [
    '..',
    '.',
    '..\\x',
    'x\\..',
    'x/y',
    '\\root',
    'C:\\x',
    'a:b',
    'nul.txt',
    'x.',
    'x ',
    'x$0',
    'a"b',
    'x\nDelete',
    'x*',
    'x?',
    '.env.qa',
    '.npmrc',
    'a.LOG',
    'uNinstall.exe',
    ''
  ])
    assert.throws(() => installerPlan([file(name)]), name)
  assert.throws(() => installerPlan([dir('A'), file('a')]))
  assert.throws(() => installerPlan([{ name: 'x' }]))
  assert.throws(() => installerPlan([]))
  assert.match(source('installer.mjs'), /entry\.isSymbolicLink\(\)/)
  assert.match(source('installer.mjs'), /for \(const name of required\) if \(!files\.has\(name\)\) throw/)
  assert.ok(plan.include.includes('!define AGLOG "' + diagnostic + '"'))
  assert.doesNotMatch(plan.include + setup + guard, /^\s*(?:Delete|RMDir|DeleteRegKey|Exec\w*)\b/im)
})

function program(remove, text, inventory = plan) {
  const sections = [...text.matchAll(/^Section(?: "Uninstall")?\r?\n([\s\S]*?)^SectionEnd/gm)]
  assert.equal(sections.length, 2)
  const macros = new Map(
    [...inventory.include.matchAll(/!macro (\w+).*?\r?\n([\s\S]*?)!macroend/g)].map(m => [m[1], m[2]])
  )
  // These small fixtures have no size hints and report every file. Consume
  // only the exact display instructions, keeping every error jump in the VM.
  assert.ok(inventory.include.includes('!define AG_FILE_TOTAL ' + inventory.files.size + '\r\n'))
  for (const name of ['AGExtract', 'AGVerify']) {
    const verify = name === 'AGVerify'
    const lines = macros.get(name).split(/\r?\n/)
    const kept = []
    let i = 0
    let done = 0
    function checkpoint() {
      if (verify) assert.equal(lines[i++], '  !if "${PREFIX}" == ""')
      assert.equal(lines[i++], '  !insertmacro AGCheckpoint ' + done + ' 0')
      if (verify) assert.equal(lines[i++], '  !endif')
    }
    checkpoint()
    while (i < lines.length) {
      const line = lines[i++]
      assert.doesNotMatch(line, /^\s*!/)
      kept.push(line)
      if (verify ? line === '  Call ${PREFIX}AGFile' : line.startsWith('  File "')) {
        assert.equal(lines[i], verify ? '  IfErrors ${FAILURE}' : '  IfErrors writeFailed')
        kept.push(lines[i++])
        done++
        checkpoint()
      }
    }
    assert.equal(done, inventory.files.size)
    macros.set(name, kept.join('\n'))
  }
  const readback = text.match(/^Function un\.AGReadback\r?\n([\s\S]*?)^FunctionEnd/m)[1]
  const section = sections[Number(remove)][1]
  const phases = ['Prepare', 'Copy', 'Verify', 'Finalize', 'Register', 'Release', 'Complete']
  const display = remove
    ? []
    : phases.flatMap(phase => ['!define AG_PHASE ' + phase, '!include "${__FILEDIR__}\\setup-phase.nsh"'])
  assert.deepEqual(
    section
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => /AG_PHASE|setup-phase/.test(line)),
    display
  )
  const directives = new Set(['!include "${FILELIST}"', ...display, '!ifdef AGLOG', '!endif'])
  assert.ok(inventory.include.includes('!define AGLOG "' + diagnostic + '"'))
  let pass = 0
  return section
    .replace(/Call un\.AGReadback/g, () => {
      const prefix = 'sweep' + ++pass
      return readback
        .replace('!insertmacro AGReadback', macros.get('AGReadback'))
        .replace(/\b(done|agEndFolder\d+)\b/g, prefix + '$1')
    })
    .replace(/!insertmacro (\w+)(?: "([^"]*)" (\w+))?/g, (_, name, prefix, failure) =>
      macros.get(name).replaceAll('${PREFIX}', prefix).replaceAll('${FAILURE}', failure)
    )
    .replaceAll('${AGLOG}', diagnostic)
    .replaceAll('${AGMAXINSTDIR}', String(inventory.maxFolder))
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => {
      if (line.startsWith('!')) {
        assert.ok(directives.has(line), line)
        return false
      }
      return line && !line.startsWith(';')
    })
}

test('the interpreter rejects unguarded verification displays and phases during removal', () => {
  for (const [text, inventory] of [
    [setup, plan],
    [managed.setup, employeePlan]
  ]) {
    const include = inventory.include.replace('  !if "${PREFIX}" == ""\r\n', '')
    assert.throws(() => program(true, text, { ...inventory, include }), assert.AssertionError)
    const changed = text.replace('Section "Uninstall"\n', 'Section "Uninstall"\n  !define AG_PHASE Verify\n')
    assert.throws(() => program(true, changed, inventory), assert.AssertionError)
  }
})

test('generated extraction, verification, directory reservation and pruning agree exactly', () => {
  const install = program(false, setup)
  const remove = program(true, setup)
  const list = (ops, call) => ops.flatMap((line, i) => (line === 'Call ' + call ? [ops[i - 1]] : []))
  assert.deepEqual(
    list(install, 'AGFolder'),
    folders.map(name => 'StrCpy $0 "$INSTDIR\\' + name + '"')
  )
  assert.deepEqual(list(remove, 'un.AGFolder'), list(install, 'AGFolder'))
  assert.deepEqual(list(remove, 'un.AGPruneFolder'), [
    ...folders.toReversed().map(name => 'StrCpy $0 "$INSTDIR\\' + name + '"'),
    'StrCpy $0 $INSTDIR'
  ])
  const checks = [...installed().keys(), diagnostic].map(name => 'StrCpy $0 "$INSTDIR\\' + name + '"')
  checks.push('StrCpy $0 "$SMPROGRAMS\\AG Desktop.lnk"')
  const prune = remove.indexOf('Call un.AGPruneFolder')
  assert.deepEqual(list(remove.slice(0, prune), 'un.AGCheckGone').sort(), checks.sort())
  assert.deepEqual(list(remove.slice(prune), 'un.AGCheckGone').sort(), checks.sort())
  assert.equal(remove.filter(op => op === 'Call un.AGRoot').length, 1)
  let output
  const extracted = []
  for (const [i, line] of install.entries()) {
    if (line.startsWith('SetOutPath ')) output = line.slice('SetOutPath "$INSTDIR'.length, -1)
    if (!line.startsWith('File ')) continue
    const file = line.slice(6, -1)
    assert.equal(output, file.includes('\\') ? '\\' + file.slice(0, file.lastIndexOf('\\')) : '')
    assert.equal(install[i + 1], 'IfErrors writeFailed')
    extracted.push(file)
  }
  assert.deepEqual(extracted.sort(), [...plan.files.keys()].sort())
  const digests = [...plan.files.values()].map(hash => 'StrCpy $1 ' + hash)
  assert.deepEqual(list(install, 'AGFile'), digests)
  assert.deepEqual(list(remove, 'un.AGFile').slice(1), digests)
  const reserve = remove.indexOf('Call un.AGDiagnostic')
  assert.ok(reserve >= 0 && reserve < remove.indexOf(digests[0]))
  assert.ok(remove.indexOf('Call un.AGDisposition') > remove.lastIndexOf('Call un.AGFile'))
  assert.match(
    source('installer.mjs'),
    /probe\.length > maxFolder[\s\S]*?writeFileSync\(list, include\)[\s\S]*?\/DAGMAXINSTDIR=/
  )
  assert.match(plan.include, /!if \$\{AGMAXINSTDIR\} != 66/)
})

// Only the section control flow and emitted manifest are interpreted. Each
// guarded operation below is an explicit substitute, including cancellation
// before Section and pending deletion until the last handle closes.
function simulate({
  employee = false,
  remove = false,
  root = target,
  silent = false,
  cancel = false,
  files = new Map(),
  shell = null,
  published = [employee ? 'menu\\AG Desktop Managed.lnk' : link, 'legacy'].includes(shell?.link)
    ? shell.root
    : null,
  fail = '',
  locked = '',
  remaining = '',
  replacement = '',
  late = false,
  fault = '',
  incomplete = '',
  text = employee ? managed.setup : setup
} = {}) {
  const inventory = employee ? employeePlan : plan
  const shortcut = employee ? 'menu\\AG Desktop Managed.lnk' : link
  const ops = program(remove, text, inventory)
  const writes = []
  const held = []
  const pending = new Set()
  const stack = []
  let linkPresent = published !== null
  let pruned = false
  function replace() {
    if (replacement === shortcut) linkPresent = true
    else if (replacement) files.set(replacement, 'replacement')
  }
  const r = {
    $INSTDIR: root,
    $EXEPATH: 'worker',
    $PLUGINSDIR: 'scratch',
    $SMPROGRAMS: 'menu',
    $AGOriginal: ''
  }
  const overlap = (other = shell.root) => {
    const a = root.toLowerCase() + '\\'
    const b = other.toLowerCase() + '\\'
    return a.startsWith(b) || b.startsWith(a)
  }
  const path = () => r.$0.slice(root.length + 1)
  const end = code => ({ code, writes, files, shell })
  if (cancel) return end(1)
  let pc = 0,
    error = false,
    status = 0
  const go = label => {
    if (!label || label === '0') return
    pc = ops.indexOf(label + ':') + 1
    assert.ok(pc, label)
  }
  const call = name => {
    if (incomplete === name) r.$AGIncomplete = '1'
    error = name === fail
    if (error) return
    switch (name) {
      case 'AGPrepareReplace':
        // This NSIS VM covers fresh install/removal and refusal only. The
        // separate native ExchangeFixture exercises actual replacement.
        error = true
        r.$AGReplaceResult = '2'
        return
      case 'AGStart':
      case 'AGFinish':
      case 'AGFolder':
      case 'un.AGStart':
      case 'un.AGRoot':
      case 'un.AGFolder':
      case 'un.AGReleaseKept':
      case 'un.AGCloseKey':
      case 'un.AGWatchRetained':
        return
      case 'un.AGConfirmPrivate':
        if (r.$AGRegistered === '0' && linkPresent !== (published !== null)) r.$AGIncomplete = '1'
        return
      case 'un.AGConfirmNames':
        if (r.$AGRegistered === '1' && linkPresent) r.$AGIncomplete = '1'
        if (r.$AGRegistered === '0') call('un.AGConfirmPrivate')
        return
      case 'un.AGPruneFolder':
        if (!pruned && late) replace()
        pruned = true
        if ([...files.keys()].some(key => (root + '\\' + key).startsWith(r.$0 + '\\'))) stack.push(r.$0)
        return
      case 'un.AGCheckParent':
        if (r.$AGNext !== '*') {
          if (r.$AGNext === r.$0) r.$AGNext = stack.pop()
          else error = true
        }
        return
      case 'AGAvailable':
        error = (!!shell && (!silent || overlap())) || (!silent && linkPresent)
        return
      case 'AGRoot':
        writes.push('root')
        return
      case 'AGPublish':
        files.set(recovery, digest(recovery))
        writes.push(recovery)
        return
      case 'AGRegister':
        writes.push('register')
        shell = { root, version: '0.8.0', link: shortcut }
        return
      case 'un.AGCheckGone':
        if (r.$0 === shortcut ? linkPresent : files.has(path())) r.$AGIncomplete = '1'
        return
      case 'un.AGReference':
        r.$1 = digest(recovery)
        return
      case 'un.AGDiagnostic':
        error = locked === path()
        if (!error && files.has(path())) held.push(path())
        return
      case 'AGFile':
      case 'un.AGFile':
        error = locked === path() || !files.has(path()) || (r.$1 !== '' && files.get(path()) !== r.$1)
        if (!error) held.push(path())
        return
      case 'un.AGOwnership':
        r.$AGRegistered = shell?.root === root ? '1' : '0'
        if (r.$AGRegistered === '1') {
          error = shell.version !== '0.8.0' || published !== root
          if (!error) held.push(shortcut)
        } else {
          error = !!shell && overlap()
          if (linkPresent && (!published || overlap(published) || (shell && published !== shell.root)))
            error = true
        }
        return
      case 'un.AGRevalidate':
        if (fault === 'arrival' && pending.size) linkPresent = true
        error = fail === 'un.AGRecord' || (r.$AGRegistered === '0' && linkPresent !== (published !== null))
        return
      case 'un.AGAbsent':
        error = shell !== null
        return
      case 'un.AGDisposition':
        if (r.$0 === '0') return pending.clear()
        for (const k of held.toReversed()) {
          if (k === fault) return (error = true)
          pending.add(k)
        }
        return
      case 'un.AGFinish':
      case 'un.AGCloseFiles':
        for (const k of pending) {
          if (k === remaining) continue
          if (k === shortcut) linkPresent = false
          else files.delete(k)
          writes.push(k)
        }
        if (pending.size && !late) replace()
        pending.clear()
        return
      default:
        assert.fail(name)
    }
  }
  while (pc < ops.length) {
    const op = ops[pc++]
    if (op.endsWith(':')) continue
    const [cmd, a, b, c, d] = op.match(/"[^"]*"|\S+/g).map(x => x.replace(/^"|"$/g, ''))
    const value = x => x.replace(/\$\w+/g, k => r[k] ?? k)
    switch (cmd) {
      case 'StrLen':
        r[a] = String(value(b).length)
        break
      case 'StrCpy':
        r[a] = value(b)
        break
      case 'IntCmp':
        go(+value(a) === +value(b) ? c : +value(a) < +value(b) ? d : op.split(' ')[5])
        break
      case 'StrCmp':
        go(value(a) === value(b) ? c : d)
        break
      case 'SetErrorLevel':
        status = +a
        break
      case 'Abort':
        return end(status)
      case 'IfSilent':
        if (silent) go(a)
        break
      case 'IfFileExists':
        if (files.size) go(b)
        break
      case 'Goto':
        go(a)
        break
      case 'ClearErrors':
        error = false
        break
      case 'IfErrors':
        go(error ? a : b)
        error = false
        break
      case 'Call':
        call(a)
        break
      case 'SetOutPath':
      case 'WriteUninstaller':
      case 'CreateShortCut':
      case 'InitPluginsDir':
        error = fail === cmd
        break
      case 'File':
        if (fail === a) error = true
        else if (fault !== 'skip:' + a) {
          files.set(a, fault === 'corrupt:' + a ? digest('changed') : inventory.files.get(a))
          writes.push(a)
        }
        break
      case 'System::Call':
        if (op.includes('NtDeleteKey')) {
          r.$0 = fail === 'unregister' ? '5' : '0'
          if (r.$0 === '0') {
            shell = null
            writes.push('unregister')
          }
        } else assert.fail(op)
        break
      case 'Push':
        stack.push(value(a))
        break
      case 'Pop':
        assert.ok(stack.length, op)
        r[a] = stack.pop()
        break
      case 'SetShellVarContext':
      case 'SetRegView':
      case 'SetOverwrite':
      case 'MessageBox':
        break
      default:
        assert.fail(op)
    }
  }
  return end(status)
}

function unchanged(options, code = 2) {
  const before = structuredClone({ files: options.files ?? new Map(), shell: options.shell ?? null })
  assert.deepEqual(simulate(options), { ...before, code, writes: [] })
}

test('welcome and uninstall cancellation precede writes, with both languages and opt-in launch', () => {
  const header = setup.split(/^Section$/m)[0]
  for (const name of ['AGIntro', 'AGTooLong', 'AGNotEmpty', 'AGWriteFailed', 'AGShellFailed', 'AGIncomplete'])
    assert.ok(header.includes('!insertmacro AGCopy ' + name + ' '))
  for (const locale of ['ENGLISH', 'SIMPCHINESE']) {
    assert.ok(header.includes('LangString ${KEY} ${LANG_' + locale + '}'))
    for (const name of ['un.AGClose', 'un.AGIncomplete'])
      assert.ok(header.includes('LangString ' + name + ' ${LANG_' + locale + '}'))
  }
  assert.match(header, /MUI_PAGE_WELCOME[\s\S]*MUI_PAGE_INSTFILES[\s\S]*MUI_FINISHPAGE_RUN_NOTCHECKED/)
  assert.match(header, /MUI_UNPAGE_CONFIRM[\s\S]*MUI_UNPAGE_INSTFILES/)
  assert.match(header, /Your settings, account and local sessions are kept/)
  assert.match(header, /Setup could not confirm the personal installation/)
  unchanged({ cancel: true }, 1)
  unchanged({ cancel: true, shell: old(), files: installed() }, 1)
  unchanged({ cancel: true, remove: true, files: installed() }, 1)
})

test('policy-independent cap, disjoint silent trial, uninstall-first and blocked destination', () => {
  assert.doesNotMatch(setup + guard, /LongPathsEnabled|ReadRegDWORD .+ HKLM/)
  const path = length => 'C:\\🌍' + 'x'.repeat(length - 5)
  for (const length of [67, 100]) {
    for (const silent of [false, true]) unchanged({ root: path(length), silent, shell: old() })
    unchanged({ root: path(length), silent: true })
  }
  const trial = simulate({ root: path(66), silent: true, shell: old() })
  assert.equal(trial.code, 0)
  assert.deepEqual(trial.files, installed())
  assert.deepEqual(trial.shell, old())
  const removed = simulate({ ...trial, root: path(66), remove: true, silent: true })
  assert.deepEqual(removed.files, new Map())
  assert.deepEqual(removed.shell, old())
  unchanged({ files: new Map([['old', 'original']]), shell: old(), silent: true })
  unchanged({ files: new Map([['notes', 'keep']]) })
  unchanged({ root: 'C:\\Second', shell: old() })
  unchanged({ silent: true, shell: old() })
  for (const root of ['C:\\Test', target + '\\nested']) {
    unchanged({ silent: true, root, shell: old() })
    unchanged({ remove: true, root, shell: old(), files: installed() })
  }
  unchanged({ silent: true, fail: 'AGRoot' })
})

test('both real sections reject cross-edition recovery, registration and shortcut substitutions', () => {
  for (const employee of [false, true]) {
    const { name, peer, setup: selected } = installerEdition(employee)
    const inventory = employee ? employeePlan : plan
    const shortcut = 'menu\\' + name + '.lnk'
    const exe = '$INSTDIR\\' + name + '.exe'
    const commands = program(false, selected, inventory)
    assert.deepEqual(
      commands.filter(op => op.startsWith('CreateShortCut ')),
      [
        'CreateShortCut "$PLUGINSDIR\\' +
          name +
          '.lnk" "' +
          exe +
          '" "" "' +
          exe +
          '" 0 SW_SHOWNORMAL "" "AG_>"'
      ]
    )
    const installed = simulate({ employee })
    assert.equal(installed.code, 0)
    assert.deepEqual(installed.shell, { root: target, version: '0.8.0', link: shortcut })
    assert.deepEqual(installed.files, new Map([...inventory.files, [recovery, digest(recovery)]]))
    const other = simulate({ employee: !employee })
    assert.equal(other.shell.link, 'menu\\' + peer + '.lnk')
    const remove = { employee, remove: true, files: installed.files, shell: installed.shell }
    unchanged({ ...remove, shell: other.shell })
    unchanged({ ...remove, files: other.files })
    unchanged({ ...remove, files: new Map([...installed.files, [recovery, digest('pre-guard')]]) })
    unchanged({ employee, shell: installed.shell })
    unchanged({ employee, silent: true, shell: installed.shell })
    const gone = simulate(remove)
    assert.equal(gone.code, 0)
    assert.equal(gone.files.size, 0)
    assert.equal(gone.shell, null)
    assert.equal(gone.writes.filter(item => item === shortcut).length, 1)
    assert.ok(!gone.writes.includes(other.shell.link))
    const silent = simulate({ employee, silent: true })
    assert.equal(silent.code, 0)
    assert.equal(silent.shell, null)
    assert.equal(simulate({ employee, remove: true, files: silent.files }).code, 0)
  }
})

test('reported and silent write failures never report success or register a partial payload', () => {
  for (const fail of [
    'AGStart',
    'AGFolder',
    'SetOutPath',
    later,
    'InitPluginsDir',
    'WriteUninstaller',
    'AGPublish',
    'CreateShortCut',
    'AGRegister'
  ]) {
    const result = simulate({ fail })
    assert.equal(result.code, 2, fail)
    assert.equal(result.shell, null, fail)
  }
  for (const fault of ['skip:' + later, 'corrupt:' + later]) {
    for (const silent of [false, true]) {
      const result = simulate({ silent, fault })
      assert.equal(result.code, 2)
      assert.ok(!result.files.has(recovery) && !result.shell)
    }
  }
})

const current = { root: target, version: '0.8.0', link }
test('registration loss preserves the working copy until ownership is restored', () => {
  for (const silent of [false, true]) {
    const { files, shell } = simulate()
    const options = { remove: true, files, published: target, silent }
    unchanged(options)
    unchanged(options)
    unchanged({ ...options, shell: { ...current, root: 'C:\\Moved' } })
    unchanged({ ...options, published: '' })
    const retry = simulate({ ...options, shell })
    assert.equal(retry.code, 0)
    assert.equal(files.size, 0)
    assert.equal(retry.writes.filter(name => name === link).length, 1)
    assert.equal(simulate({ files }).code, 0)
  }
})

test('a private trial observes a separate link and never marks it, including on late failure', () => {
  const trial = { remove: true, silent: true }
  const other = simulate({ ...trial, files: installed(), published: 'C:\\Other' })
  assert.equal(other.code, 0)
  assert.ok(!other.writes.includes(link))
  unchanged({ ...trial, files: installed(), fault: 'arrival' })
  for (const late of [false, true]) {
    const result = simulate({ ...trial, files: installed(), replacement: link, late })
    assert.equal(result.code, 2)
    assert.ok(!result.writes.includes(link))
  }
})

test('lock or ownership failure leaves every file, recovery and registration unchanged', () => {
  const common = { remove: true, silent: true, shell: current }
  for (const locked of [...installed().keys(), diagnostic])
    unchanged({ ...common, locked, files: new Map([...installed(), [diagnostic, 'log']]) })
  for (const fail of [
    'un.AGRoot',
    'un.AGFolder',
    'un.AGReference',
    'un.AGDiagnostic',
    'un.AGRecord',
    'unregister'
  ])
    unchanged({ ...common, fail, files: installed() })
  for (const fault of [required[1], recovery]) unchanged({ ...common, fault, files: installed() })
  for (const shell of [old(), { ...current, link: 'other.lnk' }])
    unchanged({ ...common, shell, files: installed() })
  for (const name of [later, required[0], required[1], recovery]) {
    const files = installed()
    files.delete(name)
    unchanged({ ...common, files })
    files.set(name, digest('personal data'))
    unchanged({ ...common, files })
  }
})

test('remove the exact payload and helper diagnostic, preserving root and nested personal files', () => {
  const result = simulate()
  assert.equal(result.code, 0)
  assert.deepEqual(result.shell, current)
  const personal = new Map([
    ['notes', 'one'],
    ['resources\\runtime\\notes', 'two'],
    [diagnostic + '.bak', 'three'],
    ['resources\\user-data\\AG Desktop.exe', 'four']
  ])
  const files = new Map([...result.files, ...personal, [diagnostic, 'log']])
  const removed = simulate({ files, remove: true, shell: result.shell })
  assert.equal(removed.code, 0)
  assert.equal(removed.shell, null)
  assert.deepEqual(removed.files, personal)
})

test('source contracts for handles, link and ARP ownership, readback and launcher confinement', () => {
  assert.match(guard, /AGChecks "un\." 0x80010000 0/)
  assert.match(guard, /StrCpy \$9 0x10081\s+Call un\.AGOpenFolder/)
  assert.match(guard, /Call AGDisjoint/)
  assert.match(guard, /Call un\.AGDisjoint/)
  assert.match(guard, /0x02200000[\s\S]*?& 0x410[\s\S]*?IntCmp \$3 0x10/)
  assert.match(guard, /Function .+AGPlain[\s\S]*?& 0x410[\s\S]*?StrCmp \$4 1 0 bad/)
  assert.match(guard, /CryptCreateHash.+0x800c[\s\S]*?CryptHashData[\s\S]*?CryptGetHashParam/)
  assert.match(
    guard,
    /Call .+AGPlain\s+IfErrors close[\s\S]*?AGDigest\s+IfErrors close\s+StrCmp \$1 \$3 0 close/
  )
  assert.match(guard, /SetFileInformationByHandle\(p r2, i 4, \*i r0, i 1\)/)
  assert.match(guard, /IShellLink::GetPath[\s\S]*?IShellLink::GetArguments[\s\S]*?IShellLink::GetDescription/)
  assert.match(guard, /Call un\.AGRecord[\s\S]*?Call un\.AGLinkReference\s+IfErrors bad\s+Call un\.AGFile/)
  assert.match(
    guard,
    /Call un\.AGIdentity\s+IfErrors close\s+StrCpy \$AGLinkId \$3[\s\S]*?Call un\.AGShortcut/
  )
  assert.match(
    guard,
    /RegCreateKeyExW[\s\S]*?StrCmp \$4 1 0 releaseKey[\s\S]*?Call AGRecord\s+IfErrors incomplete/
  )
  assert.equal((guard.match(/Call AGWrite(?:String|Flag)\s+IfErrors rollback/g) ?? []).length, 8)
  assert.doesNotMatch(guard + setup, /\b(?:ReadReg\w*|WriteReg\w*|RegDeleteKey\w*)\b/)
  assert.equal(((guard + setup).match(/NtDeleteKey\(p \$AGKey\)/g) ?? []).length, 2)
  const smoke = source('smoke.mjs')
  assert.ok(smoke.includes('TEMP: temp, TMP: temp'))
  assert.ok(smoke.includes("line.replace('$PLUGINSDIR', '$EXEDIR')"))
  const line = setup.match(/^  CreateShortCut .+/m)[0].trim()
  assert.ok(smoke.includes(line.replaceAll('\\', '\\\\')))
})

test('a failed release, disposition reset or prune forces incomplete status through section completion', () => {
  for (const incomplete of ['un.AGCloseFiles', 'un.AGPruneFolder', 'un.AGFinish']) {
    const result = simulate({ files: installed(), remove: true, incomplete })
    assert.equal(result.code, 2)
    assert.equal(result.files.size, 0)
  }
  assert.equal(simulate({ incomplete: 'AGFinish' }).code, 2)
  const text = setup.replace(
    'Call un.AGFinish\n  StrCmp $AGIncomplete 1 incomplete\n  Goto done',
    'Call un.AGFinish\n  Goto done'
  )
  assert.equal(simulate({ files: installed(), remove: true, incomplete: 'un.AGCloseFiles', text }).code, 0)
})

test('surviving managed names report incomplete removal without deleting unrelated files', () => {
  for (const remaining of [...installed().keys(), diagnostic, link]) {
    const files = new Map([...installed(), [diagnostic, 'log'], ['important.txt', 'keep']])
    const result = simulate({ remove: true, files, shell: current, remaining })
    assert.equal(result.code, 2, remaining)
    assert.equal(files.get('important.txt'), 'keep')
    if (remaining !== link) assert.ok(files.has(remaining))
  }
  const privateCopy = simulate({ remove: true, files: installed(), shell: current, root: 'C:\\Copy' })
  assert.equal(privateCopy.code, 0)
  assert.deepEqual(privateCopy.shell, current)
  assert.ok(!privateCopy.writes.includes(link))
})

test('replacements after close and during pruning survive and force incomplete status', () => {
  for (const replacement of [...installed().keys(), diagnostic, link]) {
    for (const late of [false, true]) {
      const files = new Map([...installed(), ['important.txt', 'keep']])
      const result = simulate({ remove: true, files, shell: current, replacement, late })
      assert.equal(result.code, 2, replacement)
      assert.equal(files.get('important.txt'), 'keep')
      if (replacement !== link) assert.equal(files.get(replacement), 'replacement')
      assert.ok(result.writes.filter(k => k === replacement).length <= 1)
    }
  }
  const text = setup
    .replace('Call un.AGWatchRetained\n  Call un.AGReadback', 'StrCpy $AGNext ""')
    .replace('Call un.AGConfirmNames', '')
  const files = installed()
  const result = simulate({ remove: true, files, shell: current, replacement: link, late: true, text })
  assert.equal(result.code, 0)
})

test('negative controls expose verification bypass, missing rollback and early removal', () => {
  const bypass = setup.replace('!insertmacro AGVerify "" writeFailed', '')
  assert.equal(simulate({ fault: 'skip:' + later, text: bypass }).code, 0)
  const noRollback = setup.replace('StrCpy $0 0\n  Call un.AGDisposition', '')
  const lost = simulate({
    remove: true,
    files: installed(),
    shell: current,
    fail: 'unregister',
    text: noRollback
  })
  assert.equal(lost.code, 2)
  assert.equal(lost.files.has(recovery), false)
  const early = setup.replace(
    '!insertmacro AGVerify "un." failed',
    'StrCpy $0 1\n  Call un.AGDisposition\n  Call un.AGCloseFiles\n  !insertmacro AGVerify "un." failed'
  )
  const partial = simulate({ remove: true, files: installed(), locked: later, text: early })
  assert.equal(partial.code, 2)
  assert.equal(partial.files.has(recovery), false)
})
