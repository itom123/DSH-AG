; All path arguments go through registers. Never interpolate user-supplied
; path text into a System plug-in expression. Only the uninstaller requests
; DELETE on existing files. Setup reserves it solely on a CREATE_NEW link.
!include "Win\COM.nsh"

!macro AGChecks PREFIX ACCESS SHARE
; Fast lexical refusal. AGRoot must also prove physical separation before
; creating a missing parent or accepting a private uninstall.
Function ${PREFIX}AGDisjoint
  StrCpy $1 $0 1 -1
  StrCmp $1 "\" bad
  StrCpy $1 "$0\"
  StrCpy $2 "$INSTDIR\"
  StrLen $3 $1
  StrCpy $4 $2 $3
  StrCmp $4 $1 bad
  StrLen $3 $2
  StrCpy $4 $1 $3
  StrCmp $4 $2 bad ok
  bad:
  SetErrors
  Return
  ok:
  StrCpy $AGOtherRoot $0
  ClearErrors
FunctionEnd

; The other edition is never an upgrade source. Observe only its location,
; with the same bounded REG_SZ reader. Restore our own key on every exit,
; including revalidation while the uninstall delete reservation is held.
Function ${PREFIX}AGReadForeign
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${AGPEERARP}", i 0, i 0x20119, *p.r2)i.r3'
  StrCmp $3 2 absent
  StrCmp $3 0 0 bad
  StrCpy $R9 $AGKey
  StrCpy $AGKey $2
  StrCpy $1 "InstallLocation"
  Call ${PREFIX}AGReadString
  IfErrors close
  Call ${PREFIX}AGCloseKey
  StrCpy $AGKey $R9
  StrCmp $AGIncomplete 1 bad
  StrCmp $0 "" bad
  ClearErrors
  Return
  absent:
  StrCpy $0 ""
  ClearErrors
  Return
  close:
  Call ${PREFIX}AGCloseKey
  StrCpy $AGKey $R9
  bad:
  SetErrors
FunctionEnd

; Pin the opposite edition before the same-edition peer and inventory.
; Preserve AGAvailable's silent trial root and the reverse pruning order.
Function ${PREFIX}AGPinForeign
  ; Reserve the opposite default even if its folder has not been created.
  StrCpy $R9 $AGOtherRoot
  StrCpy $0 "$LOCALAPPDATA\Programs\${AGPEEREDITION}"
  Call ${PREFIX}AGDisjoint
  IfErrors bad
  StrCpy $AGOtherRoot $R9
  Call ${PREFIX}AGReadForeign
  IfErrors bad
  StrCpy $AGForeignRoot $0
  StrCmp $0 "" ok
  StrCpy $R9 $AGOtherRoot
  Call ${PREFIX}AGDisjoint
  IfErrors bad
  StrCpy $R0 $AGOtherRoot
  StrCpy $R1 2
  Call ${PREFIX}AGPath
  IfErrors bad
  StrCmp $AGOtherId "" bad
  StrCpy $AGForeignId $AGOtherId
  StrCpy $AGForeignPath $AGOtherPath
  StrCpy $AGOtherId ""
  StrCpy $AGOtherPath ""
  StrCpy $AGOtherRoot $R9
  ok:
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; A private or pre-guard install might have no ARP entry. Under a pinned
; directory, only a missing leaf proves that this is not a mixed root.
Function ${PREFIX}AGNoForeignExe
  StrCpy $3 "$0\${AGPEEREDITION}.exe"
  System::Call 'kernel32::GetFileAttributesW(w r3)i.r4 ?e'
  Pop $5
  StrCmp $4 -1 0 bad
  StrCmp $5 2 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

Function ${PREFIX}AGCheckForeign
  Call ${PREFIX}AGReadForeign
  IfErrors bad
  StrCmpS $0 $AGForeignRoot 0 bad
  !if "${PREFIX}" == "un."
    StrCmp $0 "" files
    StrCpy $R0 $AGForeignRoot
    StrCpy $R1 4
    StrCpy $R6 $AGForeignId
    Call un.AGPath
    IfErrors bad
    files:
    ; Private readback can run after the root itself has been pruned.
    StrCmp $AGFiles 0 done
  !endif
  StrCpy $0 $INSTDIR
  Call ${PREFIX}AGNoForeignExe
  Return
  !if "${PREFIX}" == "un."
    done:
    ClearErrors
    Return
  !endif
  bad:
  SetErrors
FunctionEnd

Function ${PREFIX}AGStart
  StrCpy $AGIncomplete 0
  StrCpy $AGDirs 0
  StrCpy $AGFiles 0
  System::Alloc 52 ; BY_HANDLE_FILE_INFORMATION
  Pop $AGInfo
  System::Alloc 262144
  Pop $AGBuffer
  StrCmp $AGInfo 0 bad
  StrCmp $AGBuffer 0 bad
  ; PROV_RSA_AES, CRYPT_VERIFYCONTEXT, no persisted keys.
  System::Call 'advapi32::CryptAcquireContextW(*p.r0, p 0, p 0, i 24, i 0xf0000000)i.r2'
  IntCmp $2 0 bad
  StrCpy $AGProvider $0
  Call ${PREFIX}AGPinForeign
  Return
  bad:
  SetErrors
FunctionEnd

; IntCmp treats a System plug-in error (nonnumeric) as zero. Win32 BOOL
; success can be any nonzero integer. Keep closing even after a failure.
Function ${PREFIX}AGClose
  System::Call 'kernel32::CloseHandle(p r3)i.r4'
  IntCmp $4 0 failed
  ClearErrors
  Return
  failed:
  StrCpy $AGIncomplete 1
  SetErrors
FunctionEnd

; Keep handles in linked lists, independent of NSIS's call stack. Each node
; stores the previous node and the verified handle. Release newest first.
Function ${PREFIX}AGCloseFiles
  loop:
  IntCmp $AGFiles 0 done
  System::Call '*$AGFiles(p.r2, p.r3)'
  Call ${PREFIX}AGClose
  System::Free $AGFiles
  StrCpy $AGFiles $2
  Goto loop
  done:
FunctionEnd

Function ${PREFIX}AGPopFolder
  System::Call '*$AGDirs(p.r2, p.r3)'
  Call ${PREFIX}AGClose
  System::Free $AGDirs
  StrCpy $AGDirs $2
FunctionEnd

Function ${PREFIX}AGFinish
  Call ${PREFIX}AGCloseFiles
  !if "${PREFIX}" == "un."
    ; Private observations are read-only. Never put either handle in AGFiles.
    StrCmp $AGPeerHandle "" link
    StrCpy $3 $AGPeerHandle
    Call un.AGClose
    link:
    StrCmp $AGLink "" loop
    StrCpy $3 $AGLink
    Call un.AGClose
  !endif
  loop:
  IntCmp $AGDirs 0 done
  Call ${PREFIX}AGPopFolder
  Goto loop
  done:
  IntCmp $AGProvider 0 buffer
  System::Call 'advapi32::CryptReleaseContext(p $AGProvider, i 0)i.r4'
  IntCmp $4 0 0 buffer buffer
  StrCpy $AGIncomplete 1
  buffer:
  IntCmp $AGBuffer 0 info
  System::Free $AGBuffer
  info:
  IntCmp $AGInfo 0 finish
  System::Free $AGInfo
  finish:
FunctionEnd

; $2 = pinned object. FileIdInfo (18) contains the volume serial (64 bits)
; and FILE_ID_128. Preserve every DWORD without integer truncation.
Function ${PREFIX}AGIdentity
  System::Call 'kernel32::GetFileInformationByHandleEx(p r2, i 18, p $AGInfo, i 24)i.r3'
  IntCmp $3 0 bad
  System::Call '*$AGInfo(i.r3, i.r4, i.r5, i.r6, i.r7, i.r8)'
  StrCmp "$3:$4" "0:0" bad
  StrCmp "$5:$6:$7:$8" "0:0:0:0" bad
  StrCpy $3 "$3:$4:$5:$6:$7:$8"
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; In addition to comparing IDs, check normalized volume paths. A drive
; mapping may start below the registered root, skipping that ancestor.
Function ${PREFIX}AGSeparate
  Call ${PREFIX}AGIdentity
  IfErrors bad
  System::Call 'kernel32::GetFinalPathNameByHandleW(p r2, w.r4, i ${NSIS_MAX_STRLEN}, i 1)i.r5'
  IntCmp $5 0 bad bad
  IntOp $6 ${NSIS_MAX_STRLEN} - 1
  IntCmp $5 $6 bad 0 bad
  StrCpy $6 $4 1 -1
  StrCmp $6 "\" +2
  StrCpy $4 "$4\"
  StrCmp $R1 2 remember
  StrCmp $3 $AGOtherId bad
  StrLen $5 $AGOtherPath
  StrCpy $6 $4 $5
  StrCmp $6 $AGOtherPath bad
  ; Shared ancestors are fine. The destination itself cannot be an
  ; ancestor of the registered root, even under a different spelling.
  StrCmp $0 $R0 0 ok
  StrLen $5 $4
  StrCpy $6 $AGOtherPath $5
  StrCmp $6 $4 bad ok
  remember:
  StrCpy $AGOtherId $3
  StrCpy $AGOtherPath $4
  ok:
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; Open the directory itself, denying rename/delete. A junction or symlink in
; ANY component would otherwise let a managed filename reach another tree.
Function ${PREFIX}AGPinFolder
  StrCpy $9 0x81
  Call ${PREFIX}AGOpenFolder
FunctionEnd

Function ${PREFIX}AGOpenFolder
  System::Call 'kernel32::CreateFileW(w r0, i r9, i 3, p 0, i 3, i 0x02200000, p 0)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  System::Call 'kernel32::GetFileInformationByHandle(p r2, p $AGInfo)i.r3'
  IntCmp $3 0 close
  System::Call '*$AGInfo(i.r3)'
  IntOp $3 $3 & 0x410
  IntCmp $3 0x10 0 close close
  !if "${PREFIX}" == "un."
    ; Keep the identity of the deepest existing menu parent, including
    ; when the next component is the first missing name.
    StrCmp $R1 3 0 recheck
    Call un.AGIdentity
    IfErrors close
    StrCpy $AGMenuDir $0
    StrCpy $AGMenuId $3
    Goto save
    recheck:
    ; Rewalk under the original pins. Do not push a fresh handle above
    ; the inventory, which must retain its exact reverse pruning order.
    StrCmp $R1 4 0 pinned
    StrCmp $0 $R0 0 checked
    Call un.AGIdentity
    IfErrors close
    StrCmpS $3 $R6 0 close
    checked:
    StrCpy $3 $2
    Call un.AGClose
    Return
    pinned:
  !endif
  ; During the destination walk apply the existing volume/ID checks to
  ; both independent registrations. The drive can be mapped below a root.
  StrCmp $R1 1 0 original
  StrCmp $AGForeignId "" leaf
  StrCpy $R7 $AGOtherId
  StrCpy $R8 $AGOtherPath
  StrCpy $AGOtherId $AGForeignId
  StrCpy $AGOtherPath $AGForeignPath
  Call ${PREFIX}AGSeparate
  StrCpy $AGOtherId $R7
  StrCpy $AGOtherPath $R8
  IfErrors close
  leaf:
  StrLen $3 $0
  IntCmp $3 3 original
  Call ${PREFIX}AGNoForeignExe
  IfErrors close
  original:
  StrCmp $AGOtherRoot "" save
  StrCmp $R1 1 check
  StrCmp $0 $R0 0 save
  check:
  Call ${PREFIX}AGSeparate
  IfErrors close
  save:
  System::Call '*(p $AGDirs, p r2)p.r3'
  StrCmp $3 0 close
  StrCmp $3 error close
  StrCpy $AGDirs $3
  ClearErrors
  Return
  close:
  StrCpy $3 $2
  Call ${PREFIX}AGClose
  bad:
  SetErrors
FunctionEnd

Function ${PREFIX}AGFolder
  !if "${PREFIX}" == ""
    ; Exclusive creation also refuses pre-existing empty or inaccessible roots.
    System::Call 'kernel32::CreateDirectoryW(w r0, p 0)i.r2'
    IntCmp $2 0 0 +3 +3
    SetErrors
    Return
    Call AGPinFolder
  !else
    ; Reserve DELETE only on package directories, never on ancestors.
    StrCpy $9 0x10081
    Call un.AGOpenFolder
  !endif
FunctionEnd

; Walk a canonical, drive-qualified local path from the volume down. For the
; destination only, create missing parents one at a time during installation.
; $R0 = path. $R1 = 1 for destination, 0 for required Start menu, 2 for
; another installation, 3 for a private copy's optional Start menu,
; 4 to recheck a pinned chain against $R6 without changing the stack.
Function ${PREFIX}AGPath
  StrCpy $0 $R0 2 1
  StrCmp $0 ":\" 0 bad
  StrCpy $0 $R0 3
  System::Call 'kernel32::GetDriveTypeW(w r0)i.r2'
  StrCmp $2 3 0 bad
  System::Call 'kernel32::GetFullPathNameW(w R0, i ${NSIS_MAX_STRLEN}, w.r2, p 0)i.r3'
  IntCmp $3 0 bad bad
  IntCmp $3 ${NSIS_MAX_STRLEN} bad 0 bad
  StrCmpS $R0 $2 0 bad
  !if "${PREFIX}" == "un."
    StrCmp $R1 3 drive
    StrCmp $R1 4 0 normal
    StrCmp $0 $R0 0 walk
    StrCpy $9 0x80
    Call un.AGOpenFolder
    Return
    normal:
  !endif
  StrCmp $AGForeignId "" 0 destination
  StrCmp $AGOtherRoot "" walk
  destination:
  StrCmp $R1 1 0 walk
  ; Check the drive itself before the very first CreateDirectoryW.
  !if "${PREFIX}" == "un."
    drive:
  !endif
  StrCpy $9 0x80
  Call ${PREFIX}AGOpenFolder
  IfErrors bad
  walk:
  StrCpy $R2 3
  component:
  StrCpy $0 $R0 1 $R2
  StrCmp $0 "" bad
  StrCmp $0 "\" bad
  scan:
  StrCmp $0 ":" bad
  StrCmp $0 "/" bad
  !if "${PREFIX}" == "un."
    ; A raw shell target containing an environment reference is ambiguous.
    StrCmp $R1 2 0 literal
    StrCmp $AGPeerRoot "" literal
    StrCmp $0 "%" bad
    literal:
  !endif
  IntOp $R2 $R2 + 1
  StrCpy $0 $R0 1 $R2
  StrCmp $0 "" open
  StrCmp $0 "\" 0 scan
  open:
  StrCpy $0 $R0 $R2
  StrCpy $2 $0 1 -1
  StrCmp $2 " " bad
  StrCmp $2 "." bad
  !if "${PREFIX}" == "un."
    ; A silent trial may have no Programs folder. Remember the first
    ; missing component below a pinned parent, never accept error 3.
    StrCmp $R1 3 0 present
    System::Call 'kernel32::GetFileAttributesW(w r0)i.r2 ?e'
    Pop $3
    StrCmp $2 -1 0 present
    StrCmp $3 2 0 bad
    StrCpy $AGProbe $0
    ClearErrors
    Return
    present:
  !endif
  StrCmp $0 $R0 final
  !if "${PREFIX}" == ""
    StrCmp $R1 1 0 pin
    System::Call 'kernel32::GetFileAttributesW(w r0)i.r2 ?e'
    Pop $3
    StrCmp $2 -1 0 pin
    StrCmp $3 2 0 bad
    Call AGFolder
    Goto next
    pin:
  !endif
  Call ${PREFIX}AGPinFolder
  !if "${PREFIX}" == ""
    next:
  !endif
  IfErrors bad
  IntOp $R2 $R2 + 1
  Goto component
  final:
  StrCmp $R1 1 0 existing
  Call ${PREFIX}AGFolder
  Return
  existing:
  Call ${PREFIX}AGPinFolder
  Return
  bad:
  SetErrors
FunctionEnd

Function ${PREFIX}AGRoot
  StrCmp $AGOtherRoot "" destination
  StrCpy $R0 $AGOtherRoot
  StrCpy $R1 2
  Call ${PREFIX}AGPath
  IfErrors bad
  StrCmp $AGOtherId "" bad
  !if "${PREFIX}" == "un."
    StrCmp $AGPeerRoot "" destination
    Call un.AGPeerFile
    IfErrors bad
  !endif
  destination:
  StrCpy $R0 $INSTDIR
  StrCpy $R1 1
  Call ${PREFIX}AGPath
  StrCpy $R1 ""
  StrCpy $AGOtherRoot ""
  Return
  bad:
  SetErrors
FunctionEnd

; Inspect an open file, never a second path lookup. Refuse directories,
; reparse points and multi-link files, including the shortcut and diagnostic.
; BY_HANDLE_FILE_INFORMATION.nNumberOfLinks is at byte 40.
Function ${PREFIX}AGPlain
  System::Call 'kernel32::GetFileInformationByHandle(p r2, p $AGInfo)i.r3'
  IntCmp $3 0 bad
  System::Call '*$AGInfo(i.r3, i, i, i, i, i, i, i, i, i, i.r4)'
  !if "${PREFIX}" == "un."
    ; Detect read-only files before requesting any delete dispositions.
    IntOp $3 $3 & 0x411
  !else
    IntOp $3 $3 & 0x410
  !endif
  StrCmp $3 0 0 bad
  StrCmp $4 1 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; SHA-256 of handle $2 -> $3. The same handle stays open until commit.
Function ${PREFIX}AGDigest
  System::Call 'advapi32::CryptCreateHash(p $AGProvider, i 0x800c, p 0, i 0, *p.r4)i.r5'
  IntCmp $5 0 bad
  more:
  System::Call 'kernel32::ReadFile(p r2, p $AGBuffer, i 262144, *i.r6, p 0)i.r5'
  IntCmp $5 0 release
  StrCmp $6 0 finish
  System::Call 'advapi32::CryptHashData(p r4, p $AGBuffer, i r6, i 0)i.r5'
  IntCmp $5 0 release more more
  finish:
  System::Call 'advapi32::CryptGetHashParam(p r4, i 2, p $AGBuffer, *i 32 r6, i 0)i.r5'
  IntCmp $5 0 release
  StrCmp $6 32 0 release
  System::Call 'crypt32::CryptBinaryToStringW(p $AGBuffer, i 32, i 0x4000000c, w.r3, *i 65)i.r5'
  IntCmp $5 0 release
  System::Call 'advapi32::CryptDestroyHash(p r4)i.r5'
  IntCmp $5 0 destroyFailed
  ClearErrors
  Return
  release:
  System::Call 'advapi32::CryptDestroyHash(p r4)i.r5'
  IntCmp $5 0 destroyFailed bad bad
  destroyFailed:
  StrCpy $AGIncomplete 1
  bad:
  SetErrors
FunctionEnd

; Hash a non-empty reference file ($0 -> $1) before comparing a second copy.
Function ${PREFIX}AGReference
  System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 7, p 0, i 3, i 0x00200000, p 0)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  Call ${PREFIX}AGPlain
  IfErrors close
  System::Call 'kernel32::GetFileSize(p r2, p 0)i.r3'
  IntCmp $3 0 close close
  Call ${PREFIX}AGDigest
  IfErrors close
  StrCpy $1 $3
  StrCpy $3 $2
  Call ${PREFIX}AGClose
  Return
  close:
  StrCpy $3 $2
  Call ${PREFIX}AGClose
  bad:
  SetErrors
FunctionEnd

; $0 = absolute path, $1 = required digest. Only the reserved diagnostic
; below can call AGHold directly without a digest.
Function ${PREFIX}AGFile
  StrCmp $1 "" bad
  System::Call 'kernel32::CreateFileW(w r0, i ${ACCESS}, i ${SHARE}, p 0, i 3, i 0x00200000, p 0)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  Call ${PREFIX}AGHold
  Return
  bad:
  SetErrors
FunctionEnd

Function ${PREFIX}AGHold
  Call ${PREFIX}AGPlain
  IfErrors close
  !if "${PREFIX}" == "un."
    ; A second spelling of the published executable is never a private copy.
    StrCmp $AGPeerExe "" link
    StrCmp $0 "$INSTDIR\${AGEDITION}.exe" 0 link
    Call un.AGIdentity
    IfErrors close
    StrCmpS $3 $AGPeerExe close
    link:
    StrCmp $AGLinkId "" digest
    Call un.AGIdentity
    IfErrors close
    StrCmp $3 $AGLinkId 0 close
    StrCpy $AGLinkId ""
    digest:
  !endif
  StrCmp $1 "" hold
  Call ${PREFIX}AGDigest
  IfErrors close
  StrCmp $1 $3 0 close
  hold:
  System::Call '*(p $AGFiles, p r2)p.r3'
  StrCmp $3 0 close
  StrCmp $3 error close
  StrCpy $AGFiles $3
  ClearErrors
  Return
  close:
  StrCpy $3 $2
  Call ${PREFIX}AGClose
  SetErrors
FunctionEnd
!macroend

!insertmacro AGChecks "" 0x80000000 1
; Exclusive ownership prevents other readers keeping deletion pending after exit.
!insertmacro AGChecks "un." 0x80010000 0

; The open itself establishes presence. Never probe a mutable name and
; then reopen it for deletion. Only ERROR_FILE_NOT_FOUND is optional.
Function un.AGDiagnostic
  System::Call 'kernel32::CreateFileW(w r0, i 0x80010000, i 0, p 0, i 3, i 0x00200000, p 0)p.r2 ?e'
  Pop $3
  StrCmp $2 error bad
  StrCmp $2 -1 missing
  StrCpy $1 ""
  Call un.AGHold
  Return
  missing:
  StrCmp $3 2 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; Read back managed names while their parents are pinned.
; A surviving or inaccessible name is incomplete. Never delete by path.
Function un.AGCheckGone
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r4 ?e'
  Pop $5
  StrCmp $4 -1 0 incomplete
  StrCmp $5 2 done
  incomplete:
  StrCpy $AGIncomplete 1
  done:
FunctionEnd

; '*' is the first sweep. On the second, the stack contains only still
; pinned, nonempty directories in inventory order. Each other directory
; must itself be absent. Skip its entire subtree even on a failed lookup.
Function un.AGCheckParent
  StrCmp $AGNext "*" pinned
  StrCmpS $AGNext $0 0 missing
  Pop $AGNext
  pinned:
  ClearErrors
  Return
  missing:
  Call un.AGCheckGone
  SetErrors
FunctionEnd

Function un.AGReleaseKept
  StrCpy $R0 $AGDirs
  StrCpy $AGDirs $AGKept
  loop:
  IntCmp $AGDirs 0 done
  Call un.AGPopFolder
  Goto loop
  done:
  StrCpy $AGDirs $R0
FunctionEnd

; A retained tree can be large. Catch name changes behind the second
; sweep, including a new ASAR after its own check. Observe only names
; under the pinned application root, never the user's whole Start menu.
Function un.AGWatchRetained
  StrCmpS $AGNext $INSTDIR 0 done
  StrCpy $0 $INSTDIR
  System::Call 'kernel32::FindFirstChangeNotificationW(w r0, i 1, i 3)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  StrCmp $2 0 bad
  StrCpy $AGChanges $2
  Return
  bad:
  StrCpy $AGIncomplete 1
  done:
FunctionEnd

Function un.AGConfirmNames
  StrCmp $AGChanges "" root
  ; Zero-time poll of the directory notification only. WAIT_TIMEOUT is
  ; the only quiet result. A signal or a failed poll/close is incomplete.
  System::Call 'kernel32::WaitForSingleObject(p $AGChanges, i 0)i.r2'
  System::Call 'kernel32::FindCloseChangeNotification(p $AGChanges)i.r3'
  IntCmp $3 0 failed
  StrCmp $2 258 shortcut failed
  failed:
  StrCpy $AGIncomplete 1
  Goto shortcut
  root:
  StrCpy $0 $INSTDIR
  Call un.AGCheckGone
  shortcut:
  Call un.AGConfirmPrivate
  StrCmp $AGRegistered 1 0 done
  StrCpy $0 "$SMPROGRAMS\${AGEDITION}.lnk"
  Call un.AGCheckGone
  done:
FunctionEnd

Function un.AGPruneFolder
  ; $0 is the same reverse-inventory path as this pinned handle. It is
  ; used for readback only. Never try to remove a replacement by name.
  System::Call '*$AGDirs(p, p.r3)'
  System::Call 'kernel32::SetFileInformationByHandle(p r3, i 4, *i 1, i 1)i.r4 ?e'
  Pop $5
  StrCmp $4 error failed
  IntCmp $4 0 retained
  Call un.AGPopFolder
  ; Its parent is still pinned. A pending deletion, an unexpected error,
  ; or a newly occupied path must not be reported as a clean removal.
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r4 ?e'
  Pop $5
  StrCmp $4 -1 0 incomplete
  StrCmp $5 2 done incomplete
  retained:
  StrCmp $5 145 0 failed ; ERROR_DIR_NOT_EMPTY
  ; Require an actual remaining entry, including hidden or nested data.
  ClearErrors
  FindFirst $6 $7 "$0\*"
  IfErrors failed
  entry:
  StrCmp $7 "." more
  StrCmp $7 ".." more
  StrCmp $7 "" invalid
  FindClose $6
  IfErrors failed
  ; Reuse the list node and keep the original handle through the final
  ; readback. No reopen, allocation or second delete attempt.
  System::Call '*$AGDirs(p.r2, p.r3)'
  System::Call '*$AGDirs(p $AGKept, p r3)'
  StrCpy $AGKept $AGDirs
  StrCpy $AGDirs $2
  Push $0
  Return
  more:
  FindNext $6 $7
  IfErrors invalid entry
  invalid:
  FindClose $6
  failed:
  Call un.AGPopFolder
  incomplete:
  StrCpy $AGIncomplete 1
  done:
FunctionEnd

; FileDispositionInfo (4). Do not close a single handle until all marks
; succeed. On failure cancel marks on the still-open handles before release.
Function un.AGDisposition
  StrCpy $1 $AGFiles
  loop:
  IntCmp $1 0 done
  System::Call '*$1(p.r1, p.r2)'
  System::Call 'kernel32::SetFileInformationByHandle(p r2, i 4, *i r0, i 1)i.r3'
  IntCmp $3 0 0 loop loop
  StrCmp $0 0 resetFailed
  SetErrors
  Return
  resetFailed:
  StrCpy $AGIncomplete 1
  Goto loop
  done:
  ClearErrors
FunctionEnd

; Silent trials may coexist with a registered version in another directory.
; Neither an interactive install nor a same-location trial can take it over.
Function AGAvailable
  ; A wildcard may miss an empty directory. Check the exact name as well.
  StrCpy $0 $INSTDIR
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r2 ?e'
  Pop $3
  StrCmp $2 -1 0 bad
  StrCmp $3 2 registration
  StrCmp $3 3 0 bad
  registration:
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${ARP}", i 0, i 0x20119, *p.r2)i.r3'
  StrCmp $3 2 absent
  StrCmp $3 0 0 bad
  StrCpy $AGKey $2
  StrCpy $1 "InstallLocation"
  Call AGReadString
  IfErrors close
  Call AGCloseKey
  StrCmp $AGIncomplete 1 bad
  IfSilent 0 bad
  StrCmp $0 "" bad
  Call AGDisjoint
  Return
  close:
  Call AGCloseKey
  Goto bad
  absent:
  IfSilent ok
  StrCpy $0 "$SMPROGRAMS\${AGEDITION}.lnk"
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r2 ?e'
  Pop $3
  StrCmp $2 -1 0 bad
  StrCmp $3 2 ok
  bad:
  SetErrors
  Return
  ok:
  ClearErrors
FunctionEnd

; CopyFileW(TRUE) cannot overwrite an existing recovery executable.
Function AGPublish
  StrCpy $R4 $1
  Call AGReference
  IfErrors bad
  System::Call 'kernel32::CopyFileW(w r0, w R4, i 1)i.r2'
  IntCmp $2 0 bad
  StrCpy $0 $R4
  Call AGFile
  IfErrors bad
  Call AGCheckForeign
  Return
  bad:
  SetErrors
FunctionEnd

!macro AGRegistry PREFIX
Function ${PREFIX}AGCloseKey
  StrCmp $AGKey "" done
  System::Call 'advapi32::RegCloseKey(p $AGKey)i.r3'
  StrCpy $AGKey ""
  StrCmp $3 0 done
  StrCpy $AGIncomplete 1
  done:
FunctionEnd

; $1 = value name. Read from the held 64-bit key, never by HKCU path.
; RegGetValueW bounds and terminates its output. Also check the raw size:
; reject missing terminators, embedded NULs, extra bytes and REG_EXPAND_SZ.
Function ${PREFIX}AGReadString
  System::Call 'advapi32::RegGetValueW(p $AGKey, p 0, w r1, i 0x10000002, *i.r3, w.r0, *i 2048 r4)i.r2'
  StrCmp $2 0 0 bad
  StrCmp $3 1 0 bad
  StrLen $5 $0
  IntOp $5 $5 + 1
  IntOp $5 $5 + $5
  StrCmp $4 $5 0 bad
  System::Call 'advapi32::RegQueryValueExW(p $AGKey, w r1, p 0, *i.r3, p 0, *i.r4)i.r2'
  StrCmp $2 0 0 bad
  StrCmp $3 1 0 bad
  StrCmp $4 $5 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

Function ${PREFIX}AGReadFlag
  System::Call 'advapi32::RegQueryValueExW(p $AGKey, w r1, p 0, *i.r3, *i.r0, *i 4 r4)i.r2'
  StrCmp $2 0 0 bad
  StrCmp $3 4 0 bad
  StrCmp $4 4 0 bad
  StrCmp $0 1 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; Check the counts and the complete last-write FILETIME before and after
; reading each prefix. Keep the first removal stamp through the last mark.
Function ${PREFIX}AGShape
  System::Call 'advapi32::RegQueryInfoKeyW(p $AGKey, p 0, p 0, p 0, *i.r4, p 0, p 0, *i.r5, p 0, p 0, p 0, *l.r6)i.r3'
  StrCmp $3 0 0 bad
  StrCmp $4 0 0 bad
  StrCmp $5 $AGWritten 0 bad
  StrCmp $6 "" bad
  StrCmp $AGStamp "" remember
  StrCmpS $6 $AGStamp ok bad
  remember:
  StrCpy $AGStamp $6
  ok:
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

Function ${PREFIX}AGRecord
  Call ${PREFIX}AGShape
  IfErrors bad
  StrCmp $AGWritten 0 done
  StrCpy $1 "DisplayName"
  Call ${PREFIX}AGReadString
  IfErrors bad
  StrCmpS $0 "${AGDISPLAY}" 0 bad
  StrCmp $AGWritten 1 done
  StrCpy $1 "DisplayVersion"
  Call ${PREFIX}AGReadString
  IfErrors bad
  StrCmpS $0 "${VERSION}" 0 bad
  StrCmp $AGWritten 2 done
  StrCpy $1 "Publisher"
  Call ${PREFIX}AGReadString
  IfErrors bad
  StrCmpS $0 "AG" 0 bad
  StrCmp $AGWritten 3 done
  StrCpy $1 "InstallLocation"
  Call ${PREFIX}AGReadString
  IfErrors bad
  StrCmpS $0 $INSTDIR 0 bad
  StrCmp $AGWritten 4 done
  StrCpy $1 "DisplayIcon"
  Call ${PREFIX}AGReadString
  IfErrors bad
  StrCmpS $0 "$INSTDIR\${AGEDITION}.exe" 0 bad
  StrCmp $AGWritten 5 done
  StrCpy $1 "UninstallString"
  Call ${PREFIX}AGReadString
  IfErrors bad
  StrCmpS $0 '$\"$INSTDIR\Uninstall.exe$\"' 0 bad
  StrCmp $AGWritten 6 done
  StrCpy $1 "NoModify"
  Call ${PREFIX}AGReadFlag
  IfErrors bad
  StrCmp $AGWritten 7 done
  StrCpy $1 "NoRepair"
  Call ${PREFIX}AGReadFlag
  IfErrors bad
  done:
  Call ${PREFIX}AGShape
  Return
  bad:
  SetErrors
FunctionEnd
!macroend
!insertmacro AGRegistry ""
!insertmacro AGRegistry "un."

; Read the small, private shell link before creating any public file.
; Retain its digest in $1 and its bytes in AGBuffer. No post-copy reopen
; or allocation is needed to undo a failed write or verification.
Function AGLinkBytes
  StrCpy $0 "$PLUGINSDIR\${AGEDITION}.lnk"
  System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 1, p 0, i 3, i 0x00200000, p 0)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  Call AGPlain
  IfErrors close
  System::Call 'kernel32::GetFileSize(p r2, *i.r4)i.R4'
  StrCmp $4 0 0 close
  IntCmp $R4 0 close close
  IntCmp $R4 262144 0 0 close
  Call AGDigest
  IfErrors close
  StrCpy $1 $3
  System::Call 'kernel32::SetFilePointer(p r2, i 0, p 0, i 0)i.r3'
  StrCmp $3 0 0 close
  System::Call 'kernel32::ReadFile(p r2, p $AGBuffer, i R4, *i.r4, p 0)i.r3'
  IntCmp $3 0 close
  StrCmp $4 $R4 0 close
  StrCpy $3 $2
  Call AGClose
  Return
  close:
  StrCpy $3 $2
  Call AGClose
  bad:
  SetErrors
FunctionEnd

; CREATE_NEW, no sharing, read/write/DELETE. On failure only this handle
; may be marked for deletion. A competing link never enters this branch.
Function AGCreateLink
  Call AGLinkBytes
  IfErrors bad
  StrCpy $0 "$SMPROGRAMS\${AGEDITION}.lnk"
  System::Call 'kernel32::CreateFileW(w r0, i 0xc0010000, i 0, p 0, i 1, i 0x00200000, p 0)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  StrCpy $AGLink $2
  Call AGPlain
  IfErrors bad
  System::Call 'kernel32::WriteFile(p r2, p $AGBuffer, i R4, *i.r4, p 0)i.r3'
  IntCmp $3 0 bad
  StrCmp $4 $R4 0 bad
  System::Call 'kernel32::SetFilePointer(p r2, i 0, p 0, i 0)i.r3'
  StrCmp $3 0 0 bad
  Call AGDigest
  IfErrors bad
  StrCmp $3 $1 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

Function AGWriteString
  StrLen $5 $0
  IntOp $5 $5 + 1
  IntOp $5 $5 + $5
  System::Call 'advapi32::RegSetValueExW(p $AGKey, w r1, i 0, i 1, w r0, i r5)i.r2'
  StrCmp $2 0 0 failed
  StrCpy $AGStamp ""
  ClearErrors
  Return
  failed:
  SetErrors
FunctionEnd

Function AGWriteFlag
  System::Call 'advapi32::RegSetValueExW(p $AGKey, w r1, i 0, i 4, *i 1, i 4)i.r2'
  StrCmp $2 0 0 failed
  StrCpy $AGStamp ""
  ClearErrors
  Return
  failed:
  SetErrors
FunctionEnd

Function AGRegister
  StrCpy $R0 $SMPROGRAMS
  StrCpy $R1 0
  Call AGPath
  IfErrors bad
  StrCpy $AGLink ""
  Call AGCreateLink
  IfErrors undoLink
  ; Reserve a NEW key. An existing one, including an empty key, is foreign.
  System::Call 'advapi32::RegCreateKeyExW(p 0x80000001, w "${ARP}", i 0, p 0, i 0, i 0x3011f, p 0, *p.r2, *i.r4)i.r3'
  StrCmp $3 0 0 undoLink
  StrCpy $AGKey $2
  StrCmp $4 1 0 releaseKey
  StrCpy $AGWritten 0
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "DisplayName"
  StrCpy $0 "${AGDISPLAY}"
  Call AGWriteString
  IfErrors rollback
  StrCpy $AGWritten 1
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "DisplayVersion"
  StrCpy $0 "${VERSION}"
  Call AGWriteString
  IfErrors rollback
  StrCpy $AGWritten 2
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "Publisher"
  StrCpy $0 "AG"
  Call AGWriteString
  IfErrors rollback
  StrCpy $AGWritten 3
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "InstallLocation"
  StrCpy $0 "$INSTDIR"
  Call AGWriteString
  IfErrors rollback
  StrCpy $AGWritten 4
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "DisplayIcon"
  StrCpy $0 "$INSTDIR\${AGEDITION}.exe"
  Call AGWriteString
  IfErrors rollback
  StrCpy $AGWritten 5
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "UninstallString"
  StrCpy $0 '$\"$INSTDIR\Uninstall.exe$\"'
  Call AGWriteString
  IfErrors rollback
  StrCpy $AGWritten 6
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "NoModify"
  Call AGWriteFlag
  IfErrors rollback
  StrCpy $AGWritten 7
  Call AGRecord
  IfErrors incomplete
  StrCpy $1 "NoRepair"
  Call AGWriteFlag
  IfErrors rollback
  StrCpy $AGWritten 8
  Call AGRecord
  IfErrors incomplete
  Call AGCloseKey
  StrCpy $3 $AGLink
  Call AGClose
  Return
  rollback:
  Call AGRecord
  IfErrors incomplete
  System::Call 'ntdll::NtDeleteKey(p $AGKey)i.r0'
  StrCmp $0 0 releaseKey
  incomplete:
  StrCpy $AGIncomplete 1
  releaseKey:
  Call AGCloseKey
  undoLink:
  StrCmp $AGLink "" bad
  System::Call 'kernel32::SetFileInformationByHandle(p $AGLink, i 4, *i 1, i 1)i.r4'
  IntCmp $4 0 0 +2 +2
  StrCpy $AGIncomplete 1
  StrCpy $3 $AGLink
  Call AGClose
  StrCpy $0 "$SMPROGRAMS\${AGEDITION}.lnk"
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r4 ?e'
  Pop $5
  StrCmp $4 -1 0 remains
  StrCmp $5 2 bad
  remains:
  StrCpy $AGIncomplete 1
  bad:
  SetErrors
FunctionEnd

; Read the raw stored target. Never invoke Resolve or launch the shortcut.
; A private observer can only accept a coherent link to a separate local
; installation. AGRoot still has to prove physical separation and pin it.
Function un.AGShortcut
  System::Call 'ole32::CoInitialize(p 0)i.r2'
  StrCmp $2 0 init
  StrCmp $2 1 0 bad
  init:
  StrCpy $5 0
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r2 ".r3"
  StrCmp $3 0 0 done
  StrCmp $2 0 done
  ${IUnknown::QueryInterface} $2 '("${IID_IPersistFile}",.r3).r4'
  StrCmp $4 0 0 release
  StrCmp $3 0 release
  ${IPersistFile::Load} $3 '(r0,${STGM_SHARE_DENY_NONE}).r4'
  ${IUnknown::Release} $3 ""
  StrCmp $4 0 0 release
  ${IShellLink::GetPath} $2 '(.r3,${NSIS_MAX_STRLEN},0,4).r4'
  StrCmp $4 0 0 release
  StrCpy $R5 $INSTDIR
  StrCmp $AGProbe "" target
  StrLen $6 $3
  ; A full MAX_PATH output may already be truncated.
  IntCmp $6 259 release 0 release
  StrLen $7 "\${AGEDITION}.exe"
  IntOp $6 $6 - $7
  IntCmp $6 4 0 release
  StrCpy $R5 $3 $6
  StrCmp $AGPrivateRoot "" peer
  StrCmpS $R5 $AGPrivateRoot 0 release
  peer:
  StrCmp $AGPeerRoot "" remember
  StrCmpS $R5 $AGPeerRoot 0 release
  remember:
  StrCpy $AGPeerRoot $R5
  target:
  StrCmp $3 "$R5\${AGEDITION}.exe" 0 release
  ${IShellLink::GetArguments} $2 '(.r3,${NSIS_MAX_STRLEN}).r4'
  StrCmp $4 0 0 release
  StrCmp $3 "" 0 release
  ${IShellLink::GetDescription} $2 '(.r3,${NSIS_MAX_STRLEN}).r4'
  StrCmp $4 0 0 release
  ; Even the pre-guard employee installer supplied AG_> and its own icon.
  ; Never apply the personal 0.7.1 observation exception to that edition.
  StrCpy $7 "$R5\${AGEDITION}.exe"
  StrCmpS $3 "AG_>" working
  !ifdef AG_EMPLOYEE
  Goto release
  !else
  StrCmp $AGProbe "" release
  StrCmp $3 "" 0 release
  StrCpy $7 ""
  !endif
  working:
  ${IShellLink::GetWorkingDirectory} $2 '(.r3,${NSIS_MAX_STRLEN}).r4'
  StrCmp $4 0 0 release
  StrCmp $3 $R5 0 release
  ${IShellLink::GetIconLocation} $2 '(.r3,${NSIS_MAX_STRLEN},.r6).r4'
  StrCmp $4 0 0 release
  StrCmp $3 $7 0 release
  StrCmp $6 0 0 release
  ${IShellLink::GetShowCmd} $2 '(.r3).r4'
  StrCmp $4 0 0 release
  StrCmp $3 1 0 release
  StrCpy $5 1
  release:
  ${IUnknown::Release} $2 ""
  done:
  System::Call 'ole32::CoUninitialize()'
  StrCmp $5 1 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; Deny modification or replacement throughout the COM read. The exclusive
; delete reservation must then match both this file ID and this digest.
Function un.AGLinkReference
  System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 1, p 0, i 3, i 0x00200000, p 0)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  StrCpy $R4 $2
  Call un.AGPlain
  IfErrors close
  StrCmp $AGProbe "" identity
  System::Call 'kernel32::GetFileSize(p r2, *i.r4)i.r3'
  StrCmp $4 0 0 close
  IntCmp $3 0 close close
  IntCmp $3 262144 0 0 close
  identity:
  Call un.AGIdentity
  IfErrors close
  StrCpy $AGLinkId $3
  Call un.AGDigest
  IfErrors close
  StrCpy $1 $3
  Call un.AGShortcut
  IfErrors close
  StrCmp $AGProbe "" release
  StrCmp $AGLink "" pin
  StrCmpS "$AGLinkId/$1" $AGPeerLink 0 close
  StrCpy $AGLinkId ""
  release:
  StrCpy $3 $R4
  Call un.AGClose
  Return
  pin:
  StrCpy $AGLink $R4
  StrCpy $AGPeerLink "$AGLinkId/$1"
  ; AGHold consumes AGLinkId only for a registered delete reservation.
  StrCpy $AGLinkId ""
  ClearErrors
  Return
  close:
  StrCpy $3 $R4
  Call un.AGClose
  bad:
  SetErrors
FunctionEnd

; Only inspect a peer EXE under the already pinned local directory chain.
; Keep the first read-only handle and compare the name to it on every pass.
Function un.AGPeerFile
  StrCpy $0 "$AGPeerRoot\${AGEDITION}.exe"
  System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 1, p 0, i 3, i 0x00200000, p 0)p.r2'
  StrCmp $2 -1 bad
  StrCmp $2 error bad
  Call un.AGPlain
  IfErrors close
  System::Call 'kernel32::GetFileSize(p r2, *i.r4)i.r3'
  StrCmp $4 0 0 close
  IntCmp $3 0 close close
  Call un.AGIdentity
  IfErrors close
  StrCmp $AGPeerHandle "" pin
  StrCmpS $3 $AGPeerExe 0 close
  StrCpy $3 $2
  Call un.AGClose
  Return
  pin:
  StrCpy $AGPeerHandle $2
  StrCpy $AGPeerExe $3
  ClearErrors
  Return
  close:
  StrCpy $3 $2
  Call un.AGClose
  bad:
  SetErrors
FunctionEnd

; Missing HKCU alone says nothing about the published link. Pin the menu
; first, independently of whether another root was named by InstallLocation.
Function un.AGPrivateMenu
  StrCpy $R0 $SMPROGRAMS
  StrLen $0 $R0
  StrLen $1 "\${AGEDITION}.lnk"
  IntOp $0 $0 + $1
  IntCmp $0 259 0 0 bad
  StrCpy $R1 3
  Call un.AGPath
  IfErrors bad
  StrCmp $AGProbe "" 0 absent
  StrCpy $AGProbe "$SMPROGRAMS\${AGEDITION}.lnk"
  StrCpy $0 $AGProbe
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r2 ?e'
  Pop $3
  StrCmp $2 -1 0 inspect
  StrCmp $3 2 0 bad
  absent:
  StrCpy $0 $AGPrivateRoot
  StrCmp $0 "" ok disjoint
  inspect:
  Call un.AGLinkReference
  IfErrors bad
  StrCpy $0 $AGPeerRoot
  StrCmp $0 "" bad
  disjoint:
  Call un.AGDisjoint
  Return
  ok:
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

; Compare the original observation before and after marking, during both
; readbacks and at completion. Never switch from absent to foreign or vice
; versa. A late arrival cannot become a deletion candidate.
Function un.AGCheckPeer
  StrCpy $R0 $AGMenuDir
  StrCpy $R6 $AGMenuId
  StrCpy $R1 4
  Call un.AGPath
  IfErrors bad
  StrCpy $R0 $AGPeerRoot
  StrCmp $R0 "" 0 verify
  StrCpy $R0 $AGPrivateRoot
  StrCmp $R0 "" observed
  verify:
  StrCpy $R6 $AGOtherId
  Call un.AGPath
  IfErrors bad
  observed:
  StrCmp $AGLink "" absent
  Call un.AGPeerFile
  IfErrors bad
  StrCpy $0 $AGProbe
  Call un.AGLinkReference
  Return
  absent:
  StrCpy $0 $AGProbe
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r2 ?e'
  Pop $3
  StrCmp $2 -1 0 bad
  StrCmp $3 2 0 bad
  ClearErrors
  Return
  bad:
  SetErrors
FunctionEnd

Function un.AGConfirmPrivate
  StrCmp $AGRegistered 1 done
  Call un.AGRevalidate
  IfErrors 0 done
  StrCpy $AGIncomplete 1
  done:
FunctionEnd

; A private copy owns no shell entries. A new registration, a different
; InstallLocation or lost access during the inventory walk cancels removal.
Function un.AGAbsent
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${ARP}", i 0, i 0x20119, *p.r2)i.r3'
  StrCmp $3 2 absent
  StrCmp $3 0 0 bad
  StrCpy $AGKey $2
  Call un.AGCloseKey
  bad:
  SetErrors
  Return
  absent:
  ClearErrors
FunctionEnd

Function un.AGRevalidate
  Call un.AGCheckForeign
  IfErrors bad
  StrCmp $AGRegistered 1 registered
  StrCmp $AGPrivateRoot "" 0 other
  Call un.AGAbsent
  IfErrors bad
  Goto check
  other:
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${ARP}", i 0, i 0x20119, *p.r2)i.r3'
  StrCmp $3 0 0 bad
  StrCpy $AGKey $2
  StrCpy $1 "InstallLocation"
  Call un.AGReadString
  IfErrors close
  Call un.AGCloseKey
  StrCmp $AGIncomplete 1 bad
  StrCmpS $0 $AGPrivateRoot 0 bad
  check:
  Call un.AGCheckPeer
  Return
  registered:
  Call un.AGRecord
  Return
  close:
  Call un.AGCloseKey
  bad:
  SetErrors
FunctionEnd

Function un.AGOwnership
  StrCpy $AGRegistered 0
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${ARP}", i 0, i 0x20119, *p.r2)i.r3'
  StrCmp $3 2 private
  StrCmp $3 0 0 bad
  StrCpy $AGKey $2
  StrCpy $1 "InstallLocation"
  Call un.AGReadString
  IfErrors bad
  StrCmp $0 "" bad
  StrCmp $0 $INSTDIR registered
  Call un.AGCloseKey
  StrCmp $AGIncomplete 1 bad
  StrCpy $AGPrivateRoot $0
  Goto private
  registered:
  ; Request DELETE only for a matching installation. Keep that handle
  ; through verification, dispositions, final validation and deregistration.
  Call un.AGCloseKey
  StrCmp $AGIncomplete 1 bad
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${ARP}", i 0, i 0x30119, *p.r2)i.r3'
  StrCmp $3 0 0 bad
  StrCpy $AGKey $2
  StrCpy $AGWritten 8
  Call un.AGRecord
  IfErrors bad
  StrCpy $R0 $SMPROGRAMS
  StrCpy $R1 0
  Call un.AGPath
  IfErrors bad
  StrCpy $0 "$SMPROGRAMS\${AGEDITION}.lnk"
  Call un.AGLinkReference
  IfErrors bad
  Call un.AGFile
  IfErrors bad
  StrCpy $AGRegistered 1
  ClearErrors
  Return
  private:
  Call un.AGPrivateMenu
  Return
  bad:
  SetErrors
FunctionEnd
