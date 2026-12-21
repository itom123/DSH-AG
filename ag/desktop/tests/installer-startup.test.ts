import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const setup = read('scripts/setup.nsi')
const ops = (text: string) =>
  text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith(';'))

const layout = read('scripts/setup-layout.nsh')
const phase = read('scripts/setup-phase.nsh')

test('VI-02609 adds only approved presentation operations at checked boundaries', () => {
  // The section simulator expands the inventory, not this display include.
  // Review its entire instruction stream, including the silent and error paths.
  assert.doesNotMatch(phase, /\\\s*$/m)
  assert.deepEqual(ops(phase), [
    'IfSilent agDisplayDone${AG_PHASE}',
    'IfErrors agDisplayPreserve${AG_PHASE}',
    '!if "${AG_PHASE}" == "Prepare"',
    'StrCpy $AGTarget ${AG_FILE_TOTAL}',
    'IntOp $AGTotal $AGTarget * 2',
    'IntOp $AGTotal $AGTotal + 3',
    'StrCpy $AGStage 1',
    'StrCpy $AGCaption "$AGUI_AGPreparing"',
    'Call AGPhaseStart',
    '!else if "${AG_PHASE}" == "Copy"',
    'StrCpy $AGCaption "$AGUI_AGInstalling"',
    'Call AGPhaseStart',
    '!else if "${AG_PHASE}" == "Verify"',
    'StrCpy $AGStage 2',
    'StrCpy $AGCaption "$AGUI_AGVerifying"',
    'Call AGPhaseStart',
    '!else if "${AG_PHASE}" == "Finalize"',
    'StrCpy $AGStage 3',
    'StrCpy $AGCaption "$AGUI_AGFinalizing"',
    'Call AGPhaseStart',
    '!else if "${AG_PHASE}" == "Register"',
    '!insertmacro AGCheckpoint 1 0',
    '!else if "${AG_PHASE}" == "Release"',
    '!insertmacro AGCheckpoint 2 0',
    '!else if "${AG_PHASE}" == "Complete"',
    '!insertmacro AGCheckpoint 3 0',
    '!else',
    '!error "Unknown installer display phase"',
    '!endif',
    'ClearErrors',
    'Goto agDisplayDone${AG_PHASE}',
    'agDisplayPreserve${AG_PHASE}:',
    'SetErrors',
    'agDisplayDone${AG_PHASE}:',
    '!undef AG_PHASE'
  ])
  const code = ops(setup)
  const include = '!include "${__FILEDIR__}\\setup-phase.nsh"'
  const changes = ['Prepare', 'Copy', 'Verify', 'Finalize', 'Register', 'Release', 'Complete']
  assert.deepEqual(
    code.filter(line => /AG_PHASE|setup-phase/.test(line)),
    changes.flatMap(name => ['!define AG_PHASE ' + name, include])
  )
  for (const [name, before] of [
    ['Prepare', '!include "${FILELIST}"'],
    ['Copy', 'SetOverwrite off'],
    ['Verify', '!insertmacro AGExtract'],
    ['Finalize', '!insertmacro AGVerify "" writeFailed'],
    ['Register', 'Call AGPublish|IfErrors writeFailed|IfSilent done'],
    ['Release', 'Call AGRegister|IfErrors shellFailed|registered:'],
    ['Complete', 'done:|Call AGFinish|StrCmp $AGIncomplete 1 incomplete']
  ]) {
    const index = code.indexOf('!define AG_PHASE ' + name)
    assert.deepEqual(code.slice(index - before.split('|').length, index), before.split('|'))
    assert.equal(code[index + 1], include)
    assert.ok(index < code.indexOf('SectionEnd'))
  }
})

test('the measured bar has an independent handle and no side effects on caller state', () => {
  const code = ops(layout)
  const at = code.indexOf('!macro AGCheckpoint COUNT MIB')
  assert.deepEqual(code.slice(at + 1, code.indexOf('!macroend', at)), [
    'IfSilent +4',
    'StrCpy $AGCount ${COUNT}',
    'StrCpy $AGNextSize ${MIB}',
    'Call AGReport'
  ])
  const worker = code.slice(code.indexOf('Function AGResetEstimate'), code.indexOf('Function AGStoppedCue'))
  const allowed = [
    /^StrCmp \$LANGUAGE \$\{LANG_SIMPCHINESE\} 0 \+2$/,
    /^(?:Function AG(?:ResetEstimate|StepEstimate|Report|PhaseStart)|FunctionEnd|(?:measure|sample|rate|lower|remaining|minutes|soon|minuteText|reset|estimate|hint|paint|pose|draw|preserve|done):)$/,
    /^(?:IfErrors preserve|SetErrors|ClearErrors|Return|Goto (?:percent|paint)|Call AG(?:ResetEstimate|StepEstimate|Report|Draw))$/,
    /^(?:IntCmp|StrCmp) \$AG\w+ [^!;]+$/,
    /^StrCpy \$AG(?:SampleTick|SampleCount|PriorRate|Rate|SampleDone|SampleTotal|Count|NextSize|Estimate|Visible|LastCaption|LastHint|Pose|LastPose|LastPercent) [^!;]+$/,
    /^IntOp \$AG(?:Now|Remain|Percent|Pose|Pending|Interval|Delta|Bound) \$AG\w+ [*%/+-] (?:\d+|\$AG\w+)$/,
    /^SendMessage \$AG(?:Heading|Hint) \$\{WM_SETTEXT\} 0 "STR:\$AG(?:Visible|Estimate)"$/,
    /^System::Call 'kernel32::(?:GetTickCount\(\)|MulDiv\(i \$AGInterval, i 1000, i \$AGDelta\)|MulDiv\(i \$AGRate, i \$AGPending, i 1000\))i\.s'$/,
    /^Pop \$AG(?:StartTick|Now|Remain|Rate)$/
  ]
  for (const line of worker)
    assert.ok(
      allowed.some(rule => rule.test(line)),
      line
    )
  assert.ok(worker.includes('IntOp $AGPercent $AGPercent / $AGTotal'))
  assert.ok(worker.includes('StrCpy $AGVisible "$AGVisible     $AGPercent%"'))
  assert.ok(worker.join('|').endsWith('done:|ClearErrors|Return|preserve:|SetErrors|FunctionEnd'))
  for (const [i, op] of worker.entries()) {
    if (op.startsWith('Pop ')) assert.match(worker[i - 1], /i\.s'$/)
  }
  const draw = code.slice(code.indexOf('Function AGDraw'), code.indexOf('Function AGWindow'))
  const registers = Array.from({ length: 10 }, (_, i) => '$' + i)
  assert.deepEqual(
    draw.filter(line => line.startsWith('Push ')),
    registers.map(r => 'Push ' + r)
  )
  assert.deepEqual(
    draw.filter(line => line.startsWith('Pop ')),
    registers.reverse().map(r => 'Pop ' + r)
  )
  const button = code.slice(
    code.findIndex(line => line.startsWith('!macro AGButton ')),
    code.indexOf('Function AGSetLanguage')
  )
  const buttonRegs = ['0', '1', '2', '3', '4', '5', '6']
  assert.deepEqual(
    button.filter(line => line.startsWith('Push ')),
    buttonRegs.map(r => 'Push $' + r)
  )
  assert.deepEqual(
    button.filter(line => line.startsWith('Pop ')),
    buttonRegs.reverse().map(r => 'Pop $' + r)
  )
  assert.match(layout, /SystemParametersInfoW\(i 0x42/)
  assert.match(layout, /SystemParametersInfoW\(i 0x1042/)
  assert.match(layout, /IntersectClipRect[\s\S]*?\$\{STM_SETIMAGE\}/)
})

test('P90 has its own measured personal history entry despite sharing the P89 version', () => {
  const helper = read('scripts/installer-replacement.mjs')
  const personal = helper.slice(helper.indexOf('const personal ='), helper.indexOf('const managed ='))
  const managed = helper.slice(helper.indexOf('const managed ='), helper.indexOf('function read('))
  const names = (text: string) => [...text.matchAll(/name: '([^']+)'/g)].map(m => m[1])
  assert.deepEqual(names(personal), [
    '071.json',
    'b019.nsh',
    'b020.nsh',
    'b028.nsh',
    'b033.nsh',
    'b035.nsh',
    '082.nsh'
  ])
  assert.deepEqual(names(managed), ['b021.nsh', 'b037.nsh', '082-managed.nsh'])
  assert.match(helper, /return \(employee \? managed : personal\)\.map\(/)
  const p90 = personal.match(/name: 'b033\.nsh',[^}]+/)?.[0]
  assert.ok(p90)
  assert.deepEqual(ops(p90), [
    "name: 'b033.nsh', version: '0.8.0', count: 24215,",
    "setup: '0d08d4dcb77c16138765a1a1237caa064fbb190bf3af397864089cd5a9c7bf41',",
    "inventory: '336332a48259e05ca690dd9f1fb6426f08525dd1cf72430900c38473680d7e13',",
    "recovery: '4cf8be7267083545564e4f64c69d270dd6b8b18afede50f77e4af27622cf6b6f'"
  ])
})

test('an occupied interactive target reports work without changing the publication decision', () => {
  const helper = read('scripts/installer-replacement.mjs')
  const shell = read('scripts/windows/InstallShell.cs')
  const exchange = read('scripts/windows/InstallExchange.cs')
  const replacing = ops(read('scripts/setup-replace.nsh'))
  assert.match(helper, /'\/target:winexe'/)
  assert.match(helper, /'\/DAGFOLDERCOUNT=' \+ folders\.length/)
  assert.match(
    helper,
    /name: 'b028\.nsh'[\s\S]*?recovery: 'd095049525190c70d09ae34499fa64050a4a120991dd20663e1fce6ee700b4a9'/
  )
  assert.match(shell, /if \(stage==null\) exchange\.Run\(null,null,_=>\{\}\);/)
  assert.match(shell, /view\.Write\(0,phase\*100000000\+count\)/)
  assert.match(
    exchange,
    /boundary\("published"\);[\s\S]*?meter\(3,work\)[\s\S]*?Win\(CommitTransaction\(tx\)\);[\s\S]*?meter\(4,work\)[\s\S]*?cleanup\.Collect/
  )
  assert.match(setup, /IfSilent refused\s+Call AGPrepareReplace\s+IfErrors replaceFailed/)
  const reg = Array.from({ length: 8 }, (_, i) => '$' + i)
  const start = replacing.indexOf('Function AGRunApply')
  assert.deepEqual(replacing.slice(start + 1, replacing.indexOf('FunctionEnd', start)), [
    ...reg.map(r => 'Push ' + r),
    'Call AGWaitReplacement',
    ...reg.reverse().map(r => 'Pop ' + r)
  ])
  const poll = replacing.slice(replacing.indexOf('Function AGReadWork'), start).join('\n')
  assert.doesNotMatch(
    poll,
    /AGReplaceResult|AGIncomplete|AGFinish|AGCommit|AGRegister|SetErrorLevel|SetFocus/
  )
  assert.match(
    poll,
    /IntCmp \$2 \$AGWorkDone limit refresh limit[\s\S]*IntCmp \$2 \$AGWorkTotal update update refresh/
  )
  const wait = replacing
    .slice(replacing.indexOf('Function AGWaitReplacement'), replacing.indexOf('Function AGCommitReplace'))
    .join('\n')
  assert.match(wait, /CreateProcessW\(w r0, w r1, p 0, p 0, i 0, i 0x08000000,/)
  assert.match(
    wait,
    /WaitForSingleObject\(p \$AGProc, i 200\)[\s\S]*?GetExitCodeProcess[\s\S]*?StrCpy \$AGReplaceResult \$1/
  )
  assert.match(wait, /StrCmp \$AGReplaceResult 0 0 bad\nStrCpy \$AGWorkDone \$AGWorkTotal/)
  assert.match(layout, /IntOp \$AGPercent \$AGPercent \+ \$AGWorkDone/)
  assert.match(
    layout,
    /Function AGStoppedCue[\s\S]*?AGButton \$mui\.Button\.Cancel AGCancelArt "\$AGUI_AGCloseButton"/
  )
  assert.match(layout, /StrCpy \$AGEstimate "\$AGUI_AGEstimating"[\s\S]*?IntCmp \$AGPriorRate 0 done done/)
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
  assert.ok(code.includes('!include "${__FILEDIR__}\\setup-layout.nsh"'))
  assert.match(layout, /Call muiPageLoadFullWindow/)
  for (const control of ['ProgressBar', 'Text', 'ShowLogButton', 'Log']) {
    assert.ok(layout.includes('ShowWindow $mui.InstFilesPage.' + control + ' ${SW_HIDE}'))
  }
  assert.ok(layout.includes('SetDetailsPrint none'))
  assert.match(layout, /AGPlace \$mui\.FinishPage\.Run /)
  const ui = [setup, layout, phase].join('\n')
  assert.doesNotMatch(ui, /\b(?:EnableWindow|SetFocus|Sleep|SetTimer|DetailPrint)\b|"_>/)
  assert.doesNotMatch(ui, /^LangString .*(?:\$INSTDIR|\$SMPROGRAMS|\.exe|Upgrade requires prior removal)/im)
  const captions = ops(ui).filter(line => line.startsWith('!insertmacro AGCopy '))
  for (const row of captions) {
    assert.match(row, /^!insertmacro AGCopy AG\w+ "[^"]+" "[^"]+"$/u)
    assert.match(row, /\p{Script=Han}/u)
    assert.ok(!row.includes('%'))
    assert.ok(ui.includes('!insertmacro AGBind ' + row.split(' ')[2]))
  }
  assert.match(setup, /LangString \$\{KEY\} \$\{LANG_ENGLISH\} "\$\{EN\}"/)
  assert.match(setup, /LangString \$\{KEY\} \$\{LANG_SIMPCHINESE\} "\$\{ZH\}"/)
  assert.match(layout, /AGChangeLanguage[\s\S]*?Call AGWelcomeText/)
  assert.match(layout, /AGWidth \* 618[\s\S]*?\$AGArtW \/ 1000/)
  assert.match(layout, /IntOp \$AGBar \$AGBar \* \$AGPercent/)
  assert.match(setup, /AddFontResourceExW.*0x30[\s\S]*?RemoveFontResourceExW.*0x30/)
})
