; Runs the install helper and follows its progress. The helper does all the
; work on the program folder, the shortcut and the registration. See
; windows\InstallShell.cs for its commands and exit codes.
Var AGCommand
Var AGResult
Var AGStep
Var AGPart
Var AGProcess
Var AGProcessId
Var AGView

; AGCommand holds the arguments. AGResult receives the exit code. A helper
; that cannot start, or whose end cannot be read, never counts as success.
!macro AGRunner UN
Function ${UN}AGRun
  StrCpy $AGResult 5
  StrCpy $AGView 0
  StrCpy $AGProcess 0
  System::Call 'kernel32::GlobalAlloc(i 0x40, p 104)p.r2'
  System::Call 'kernel32::GlobalAlloc(i 0x40, p 24)p.r3'
  StrCmp $2 0 free
  StrCmp $3 0 free
  !if ${NSIS_PTR_SIZE} == 8
    System::Call '*$2(i 104)'
  !else
    System::Call '*$2(i 68)'
  !endif
  StrCpy $0 "$PLUGINSDIR\ag-setup.exe"
  StrCpy $1 '"$0" $AGCommand'
  System::Call 'kernel32::CreateProcessW(w r0, w r1, p 0, p 0, i 0, i 0x08000000, p 0, w "$PLUGINSDIR", p r2, p r3)i.r4'
  StrCmp $4 0 free
  StrCmp $4 error free
  System::Call '*$3(p.r5, p.r6, i.r7, i)'
  StrCpy $AGProcess $5
  StrCpy $AGProcessId $7
  System::Call 'kernel32::CloseHandle(p r6)'
  free:
  ; Before the loop, because AGSample and AGReport use the same registers.
  System::Call 'kernel32::GlobalFree(p r3)'
  System::Call 'kernel32::GlobalFree(p r2)'
  StrCmp $AGProcess 0 done
  wait:
  System::Call 'kernel32::WaitForSingleObject(p $AGProcess, i 200)i.r0'
  StrCmp $0 258 tick
  StrCmp $0 0 ended
  ; The wait itself failed. Never abandon a helper that may still be working.
  System::Call 'kernel32::GetExitCodeProcess(p $AGProcess, *i.r1)i.r0'
  StrCmp $0 0 lost
  StrCmp $1 259 0 ended
  Sleep 200
  tick:
  Call ${UN}AGSample
  Call ${UN}AGReport
  Goto wait
  ended:
  System::Call 'kernel32::GetExitCodeProcess(p $AGProcess, *i.r1)i.r0'
  StrCmp $0 0 lost
  StrCpy $AGResult $1
  Goto close
  lost:
  StrCpy $AGResult 4
  close:
  System::Call 'kernel32::CloseHandle(p $AGProcess)'
  StrCmp $AGView 0 done
  System::Call 'kernel32::UnmapViewOfFile(p $AGView)'
  StrCpy $AGView 0
  done:
FunctionEnd

; One number: step * 10000 + thousandths done. It is only shown.
Function ${UN}AGSample
  StrCmp $AGView 0 0 read
  System::Call 'kernel32::OpenFileMappingW(i 4, i 0, w "Local\AG.Desktop.Progress.$AGProcessId")p.r1'
  StrCmp $1 0 done
  System::Call 'kernel32::MapViewOfFile(p r1, i 4, i 0, i 0, i 4)p.r2'
  System::Call 'kernel32::CloseHandle(p r1)'
  StrCmp $2 0 done
  StrCpy $AGView $2
  read:
  System::Call '*$AGView(i.r0)'
  IntCmp $0 10000 0 done
  IntOp $AGStep $0 / 10000
  IntOp $AGPart $0 % 10000
  done:
FunctionEnd

; Windows cannot delete the temporary folder while it is the current one.
Function ${UN}AGLeave
  SetOutPath "$TEMP"
FunctionEnd
!macroend
