import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const ops = (text: string) =>
  text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith(';'))
const setup = read('scripts/setup.nsi')
const layout = read('scripts/setup-layout.nsh')
const helper = read('scripts/setup-helper.nsh')
const body = (code: string[], start: string, end: string) => {
  const at = code.indexOf(start)
  assert.ok(at >= 0, start)
  return code.slice(at + 1, code.indexOf(end, at))
}

test('the setup script leaves the program folder, shortcut and registry to the helper', () => {
  const code = [...ops(setup), ...ops(layout), ...ops(helper)]
  const touching =
    /^(?:File|Delete|RMDir|Rename|CopyFiles|CreateDirectory|CreateShortCut|WriteUninstaller|WriteReg\w*|DeleteReg\w*|Exec\w*|nsExec\S*)\b/i
  assert.deepEqual(
    code.filter(line => touching.test(line)),
    [
      'File "/oname=$PLUGINSDIR\\ag-type.ttf" "${AGUIFONT}"',
      'File "/oname=ag-setup.exe" "${AGINSTALL}"',
      'File "/oname=payload.bin" "${AGPAYLOAD}"',
      'WriteUninstaller "$PLUGINSDIR\\Uninstall.exe"',
      'Delete "$PLUGINSDIR\\payload.bin"',
      'File "/oname=ag-setup.exe" "${AGREMOVE}"'
    ]
  )
  assert.deepEqual(
    code.filter(line => line.startsWith('SetOutPath ')),
    ['SetOutPath "$PLUGINSDIR"', 'SetOutPath "$INSTDIR"', 'SetOutPath "$PLUGINSDIR"', 'SetOutPath "$TEMP"']
  )
  assert.equal(code.join('\n').match(/CreateProcessW/g)?.length, 1)
  assert.match(setup, /^SetCompressor lzma\r?$/m)
  assert.match(setup, /SetCompress off\s+File "\/oname=payload\.bin"[^\n]+\s+SetCompress auto/)
})

test('a silent setup is a trial, and only exit code 0 counts as success', () => {
  const code = ops(setup)
  const install = body(code, 'Section', 'SectionEnd')
  const remove = body(code, 'Section "Uninstall"', 'SectionEnd')
  const at = install.indexOf('IfSilent 0 +2')
  assert.match(install[at - 1], /^StrCpy \$AGCommand 'install "\$INSTDIR" /)
  assert.match(install[at + 1], /^StrCpy \$AGCommand 'trial "\$INSTDIR" /)
  for (const [section, run, leave] of [
    [install, 'Call AGRun', 'Call AGLeave'],
    [remove, 'Call un.AGRun', 'Call un.AGLeave']
  ] as const) {
    const after = section.slice(section.indexOf(run) + 1).filter(line => !line.startsWith('Delete '))
    assert.equal(after[0], 'StrCmp $AGResult 0 done')
    const done = after.indexOf('done:')
    assert.deepEqual(after.slice(done - 4, done), ['stop:', leave, 'SetErrorLevel 2', 'Abort'])
    // Every path to the end that is not success shows one message.
    for (const line of after.slice(1, done).filter(line => line.startsWith('MessageBox ')))
      assert.ok(line.endsWith(' /SD IDOK'))
    assert.ok(!after.slice(1, done).includes('Goto done'))
  }
  // A helper that never started, or whose exit code is unknown, is a failure.
  const run = body(ops(helper), 'Function ${UN}AGRun', 'FunctionEnd')
  assert.equal(run[0], 'StrCpy $AGResult 5')
  assert.deepEqual(
    run.filter(line => line.startsWith('StrCpy $AGResult ')),
    ['StrCpy $AGResult 5', 'StrCpy $AGResult $1', 'StrCpy $AGResult 4']
  )
  // Freeing a register that the progress code has reused froze the window.
  assert.ok(run.findLastIndex(line => line.includes('GlobalFree')) < run.indexOf('wait:'))
  const shown = body(ops(helper), 'Function ${UN}AGSample', 'FunctionEnd')
  assert.ok(!shown.some(line => line.includes('AGResult')))
})

test('drawing restores every register it uses', () => {
  const code = ops(layout)
  for (const [part, count] of [
    [code.slice(code.indexOf('Function AGDraw'), code.indexOf('Function AGWindow')), 10],
    [
      code.slice(
        code.findIndex(line => line.startsWith('!macro AGButton ')),
        code.indexOf('Function AGSetLanguage')
      ),
      7
    ]
  ] as const) {
    const registers = Array.from({ length: count }, (_, i) => '$' + i)
    assert.deepEqual(
      part.filter(line => line.startsWith('Push ')),
      registers.map(r => 'Push ' + r)
    )
    assert.deepEqual(
      part.filter(line => line.startsWith('Pop ')),
      registers.toReversed().map(r => 'Pop ' + r)
    )
  }
  assert.match(layout, /SystemParametersInfoW\(i 0x42/)
  assert.match(layout, /SystemParametersInfoW\(i 0x1042/)
  assert.match(layout, /IntersectClipRect[\s\S]*?\$\{STM_SETIMAGE\}/)
})

test('every released setup has its own pinned history entry', async () => {
  const { history }: { history(employee: boolean): Record<string, string>[] } = await import(
    new URL('../scripts/installer-helper.mjs', import.meta.url).href
  )
  const names = (employee: boolean) => history(employee).map(entry => entry.name)
  assert.deepEqual(names(false), [
    '071.json',
    'b019.nsh',
    'b020.nsh',
    'b028.nsh',
    'b033.nsh',
    'b035.nsh',
    '082.nsh',
    '090.json'
  ])
  assert.deepEqual(names(true), ['b021.nsh', 'b037.nsh', '082-managed.nsh', '090-managed.json'])
  const all = [...history(false), ...history(true)]
  for (const key of ['setup', 'inventory', 'recovery']) {
    const values = all.map(entry => entry[key])
    assert.equal(new Set(values).size, all.length, key)
    for (const value of values) assert.match(value, /^[a-f0-9]{64}$/)
  }
})

test('MUI keeps native cancellation, warnings, details and opt-in launch in both languages', () => {
  const code = ops(setup)
  for (const [page, cue] of [
    ['WELCOME', 'AGWelcomeCue'],
    ['INSTFILES', 'AGWorkingCue'],
    ['FINISH', 'AGFinishCue']
  ]) {
    const show = code.indexOf('!define MUI_PAGE_CUSTOMFUNCTION_SHOW ' + cue)
    assert.ok(show >= 0 && show < code.indexOf('!insertmacro MUI_PAGE_' + page))
  }
  assert.ok(code.includes('!define MUI_ABORTWARNING'))
  assert.ok(code.includes('!define MUI_FINISHPAGE_RUN_NOTCHECKED'))
  assert.ok(code.includes('!define MUI_PAGE_CUSTOMFUNCTION_LEAVE AGStoppedCue'))
  assert.ok(code.includes('!define MUI_INSTFILESPAGE_ABORTHEADER_TEXT "$(AGStopped)"'))
  assert.match(layout, /Call muiPageLoadFullWindow/)
  for (const control of ['ProgressBar', 'Text', 'ShowLogButton', 'Log']) {
    assert.ok(layout.includes('ShowWindow $mui.InstFilesPage.' + control + ' ${SW_HIDE}'))
  }
  assert.ok(layout.includes('SetDetailsPrint none'))
  assert.match(layout, /AGPlace \$mui\.FinishPage\.Run /)
  const ui = setup + '\n' + layout
  assert.doesNotMatch(ui, /\b(?:EnableWindow|SetFocus|Sleep|SetTimer|DetailPrint)\b|"_>/)
  assert.doesNotMatch(ui, /^LangString .*(?:\$INSTDIR|\$SMPROGRAMS|\.exe|Upgrade requires prior removal)/im)
  const captions = ops(ui).filter(line => line.startsWith('!insertmacro AGCopy '))
  for (const row of captions) {
    assert.match(row, /^!insertmacro AGCopy AG\w+ "[^"]+" "[^"]+"$/u)
    assert.match(row, /\p{Script=Han}/u)
    assert.ok(!row.includes('%'))
    const key = row.split(' ')[2]
    assert.ok(ui.includes('!insertmacro AGBind ' + key), key)
    assert.ok(ui.includes('$AGUI_' + key) || ui.includes('$(' + key + ')'), key + ' is shown somewhere')
  }
  assert.match(setup, /LangString \$\{KEY\} \$\{LANG_ENGLISH\} "\$\{EN\}"/)
  assert.match(setup, /LangString \$\{KEY\} \$\{LANG_SIMPCHINESE\} "\$\{ZH\}"/)
  assert.match(layout, /AGChangeLanguage[\s\S]*?Call AGWelcomeText/)
  assert.match(layout, /AGWidth \* 618[\s\S]*?\$AGArtW \/ 1000/)
  assert.match(layout, /IntOp \$AGBar \$AGBar \* \$AGPercent/)
  assert.match(setup, /AddFontResourceExW.*0x30[\s\S]*?RemoveFontResourceExW.*0x30/)
})
