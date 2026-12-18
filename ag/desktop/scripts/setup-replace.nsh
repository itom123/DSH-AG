; Only an occupied interactive default destination can enter this branch.
; The helper also derives its own paths from current-user known folders.
Var AGOriginal
Var AGStageId
Var AGReplaceResult
Var AGRecoverySHA

Function AGPinReplacement
  StrCpy $0 "$PLUGINSDIR\ag-replace.exe"
  StrCpy $1 "${AGREPLACE_SHA}"
  Call AGFile
FunctionEnd

Function AGPrepareReplace
  StrCpy $AGReplaceResult 2
  StrCmpS $INSTDIR "$LOCALAPPDATA\Programs\${AGEDITION}" 0 bad
  ClearErrors
  InitPluginsDir
  IfErrors bad
  SetOverwrite off
  File "/oname=$PLUGINSDIR\ag-replace.exe" "${AGREPLACE}"
  IfErrors bad
  Call AGStart
  IfErrors release
  Call AGPinReplacement
  IfErrors release
  ExecWait '"$PLUGINSDIR\ag-replace.exe" check' $AGReplaceResult
  IfErrors release
  StrCmp $AGReplaceResult 0 0 release
  System::Call 'kernel32::GetCurrentProcessId()i.r0'
  IntCmp $0 0 release
  IntFmt $AGStageId "%08X" $0
  StrCpy $AGOriginal $INSTDIR
  ; Additional measured units for an occupied target only. Each of the
  ; N + 1 names includes recovery. There are D folder pairs plus the
  ; stage root. Stale-only files earn no speculative progress.
  IntOp $AGPairTotal $AGTarget + 1
  IntOp $AGPairTotal $AGPairTotal + ${AGFOLDERCOUNT}
  IntOp $AGPairTotal $AGPairTotal * 2
  IntOp $AGApplyTotal $AGPairTotal + $AGTarget
  IntOp $AGApplyTotal $AGApplyTotal + 1
  IntOp $AGWorkTotal $AGTarget + 1
  IntOp $AGWorkTotal $AGWorkTotal * 2
  IntOp $AGWorkTotal $AGWorkTotal + $AGPairTotal
  IntOp $AGWorkTotal $AGWorkTotal + ${AGFOLDERCOUNT}
  IntOp $AGWorkTotal $AGWorkTotal + 1
  IntOp $AGTotal $AGTotal + $AGWorkTotal
  !ifdef AG_EMPLOYEE
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\M$AGStageId"
  !else
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\P$AGStageId"
  !endif
  ; AGRoot reserves the new leaf exclusively. It is shorter than either
  ; edition's default, preserving the deep-path budget.
  ClearErrors
  Return
  release:
  Call AGFinish
  bad:
  SetErrors
FunctionEnd


Var AGProc
Var AGPid
Var AGView

; Poll on the InstFiles worker only. The UI thread keeps its native message
; loop and MUI's cancellation rules. No child can set a success status via
; this optional view. Never read strings or commands from shared memory.
Function AGReadWork
  StrCmp $AGView 0 0 sample
  StrCpy $0 "Local\AG.Desktop.Progress.$AGPid"
  System::Call 'kernel32::OpenFileMappingW(i 4, i 0, w r0)p.r1'
  StrCmp $1 0 refresh
  StrCmp $1 error refresh
  System::Call 'kernel32::MapViewOfFile(p r1, i 4, i 0, i 0, i 4)p.r2'
  System::Call 'kernel32::CloseHandle(p r1)'
  StrCmp $2 0 refresh
  StrCmp $2 error refresh
  StrCpy $AGView $2
  sample:
  System::Call '*$AGView(i.r0)'
  IntOp $1 $0 / 100000000
  IntOp $2 $0 % 100000000
  IntCmp $1 $AGWorkerStep valid refresh valid
  valid:
  IntCmp $1 4 phase phase refresh
  phase:
  IntCmp $2 $AGWorkDone limit refresh limit
  limit:
  IntCmp $2 $AGWorkTotal update update refresh
  update:
  StrCpy $AGWorkDone $2
  StrCmp $AGWorkerStep $1 refresh
  StrCpy $AGWorkerStep $1
  Call AGResetEstimate
  StrCpy $AGSampleCount $AGWorkDone
  StrCmp $1 1 refresh
  StrCpy $AGCaption "$AGUI_AGApplying"
  StrCmp $1 2 refresh
  StrCpy $AGCaption "$AGUI_AGSaving"
  StrCmp $1 3 refresh
  StrCpy $AGCaption "$AGUI_AGCleaning"
  refresh:
  ClearErrors
  Call AGReport
FunctionEnd

Function AGRunApply
  ; Preserve the scratch registers of the former ExecWait caller.
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Call AGWaitReplacement
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function AGWaitReplacement
  ; Exact executable path and quoted arguments. Do not inherit handles.
  ; STARTUPINFO and PROCESS_INFORMATION have zeroed pointer-sized fields.
  StrCpy $AGView 0
  StrCpy $AGWorkerStep 1
  StrCpy $AGCaption "$AGUI_AGPair"
  Call AGResetEstimate
  ClearErrors
  Call AGReport
  System::Call 'kernel32::GlobalAlloc(i 0x40, p 104)p.r2'
  StrCmp $2 0 bad
  StrCmp $2 error bad
  System::Call 'kernel32::GlobalAlloc(i 0x40, p 24)p.r3'
  StrCmp $3 0 freeStart
  StrCmp $3 error freeStart
  !if ${NSIS_PTR_SIZE} == 8
    System::Call '*$2(i 104)'
  !else
    System::Call '*$2(i 68)'
  !endif
  StrCpy $0 "$PLUGINSDIR\ag-replace.exe"
  StrCpy $1 '"$0" apply "$AGRecoverySHA" "$AGStageId"'
  System::Call 'kernel32::CreateProcessW(w r0, w r1, p 0, p 0, i 0, i 0x08000000, p 0, p 0, p r2, p r3)i.r4'
  IntCmp $4 0 freeInfo
  System::Call '*$3(p.r5, p.r6, i.r7, i)'
  StrCpy $AGProc $5
  StrCpy $AGPid $7
  System::Call 'kernel32::CloseHandle(p r6)'
  System::Call 'kernel32::GlobalFree(p r3)'
  System::Call 'kernel32::GlobalFree(p r2)'
  wait:
  System::Call 'kernel32::WaitForSingleObject(p $AGProc, i 200)i.r0'
  StrCmp $0 258 tick
  StrCmp $0 0 exited
  ; If the wait API fails, still await a live child. A notification is
  ; never evidence of completion or permission to abandon a transaction.
  System::Call 'kernel32::GetExitCodeProcess(p $AGProc, *i.r1)i.r0'
  IntCmp $0 0 uncertain
  StrCmp $1 259 0 result
  Sleep 200
  tick:
  Call AGReadWork
  Goto wait
  exited:
  System::Call 'kernel32::GetExitCodeProcess(p $AGProc, *i.r1)i.r0'
  IntCmp $0 0 uncertain
  result:
  StrCpy $AGReplaceResult $1
  Goto close
  uncertain:
  StrCpy $AGReplaceResult 4
  close:
  System::Call 'kernel32::CloseHandle(p $AGProc)'
  StrCmp $AGView 0 closed
  System::Call 'kernel32::UnmapViewOfFile(p $AGView)'
  StrCpy $AGView 0
  closed:
  StrCmp $AGReplaceResult 0 0 bad
  StrCpy $AGWorkDone $AGWorkTotal
  StrCpy $AGWorkerStep 0
  StrCpy $AGCaption "$AGUI_AGFinalizing"
  ClearErrors
  Return
  freeInfo:
  System::Call 'kernel32::GlobalFree(p r3)'
  freeStart:
  System::Call 'kernel32::GlobalFree(p r2)'
  bad:
  SetErrors
FunctionEnd

Function AGCommitReplace
  StrCpy $AGReplaceResult 2
  ClearErrors
  SetOutPath "$PLUGINSDIR"
  IfErrors release
  StrCpy $0 "$PLUGINSDIR\Uninstall.exe"
  Call AGReference
  IfErrors release
  StrCpy $AGRecoverySHA $1
  ; Release the read reservations only after AGPublish. Acquire exclusive
  ; transacted handles and verify both inventories again before changing names.
  Call AGFinish
  StrCpy $INSTDIR $AGOriginal
  StrCmp $AGIncomplete 1 bad
  StrCpy $AGProvider 0
  StrCpy $AGOtherRoot ""
  StrCpy $AGOtherId ""
  StrCpy $AGOtherPath ""
  Call AGStart
  IfErrors release
  Call AGPinReplacement
  IfErrors release
  Call AGRunApply
  IfErrors release
  StrCmp $AGReplaceResult 0 0 release
  ClearErrors
  Return
  release:
  Call AGFinish
  bad:
  SetErrors
FunctionEnd
