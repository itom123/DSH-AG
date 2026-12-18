Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestLongPathAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 32
SetDatablockOptimize on
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${VERSION}.0"
; Only the compiler selects an edition. Never accept names from setup arguments.
!ifdef AG_EMPLOYEE
!define AGEDITION "AG Desktop Managed"
!define AGDISPLAY "AG_> (Managed)"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\AGDesktopManaged"
!define AGPEERARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\AGDesktop"
!define AGPEEREDITION "AG Desktop"
Name "${AGDISPLAY}"
InstallDir "$LOCALAPPDATA\Programs\AG Desktop Managed"
VIAddVersionKey "ProductName" "${AGDISPLAY}"
!else
!define AGEDITION "AG Desktop"
!define AGDISPLAY "AG_>"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\AGDesktop"
!define AGPEERARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\AGDesktopManaged"
!define AGPEEREDITION "AG Desktop Managed"
Name "AG_>"
InstallDir "$LOCALAPPDATA\Programs\AG Desktop"
VIAddVersionKey "ProductName" "AG_>"
!endif
OutFile "${OUTFILE}"
BrandingText "${AGDISPLAY}  ${VERSION}    /    Windows x64"
VIAddVersionKey "FileDescription" "${AGDISPLAY} – Windows x64"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "AG"
!include "MUI2.nsh"
!define MUI_ICON "${AGICON}"
!define MUI_UNICON "${AGICON}"
; VI-02600–02604. Only the installer uses the Studio + Strike plate.
; The original header is still used on the uninstaller's standard pages.
!define MUI_WELCOMEFINISHPAGE_BITMAP "${AGWIZARD}"
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH "AspectFitHeight"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${AGHEADER}"
!define MUI_HEADERIMAGE_BITMAP_STRETCH "AspectFitHeight"
; VI-02605–02608. Leave Cancel, the confirmation and its defaults to MUI.
!define MUI_ABORTWARNING
!ifdef AG_EMPLOYEE
!define MUI_WELCOMEPAGE_TITLE "$(AGManagedWelcome)"
!define MUI_WELCOMEPAGE_TEXT "$(AGManagedIntro)"
!define AG_OCCUPIED "$AGUI_AGManagedNotEmpty"
!else
!define MUI_WELCOMEPAGE_TITLE "$(AGWelcome)"
!define MUI_WELCOMEPAGE_TEXT "$(AGIntro)"
!define AG_OCCUPIED "$AGUI_AGNotEmpty"
!endif
!define MUI_PAGE_CUSTOMFUNCTION_SHOW AGWelcomeCue
!insertmacro MUI_PAGE_WELCOME

; VI-02609. Only the installer uses these headers. MUI 3.13 leaves the
; abort header defines in scope when declaring the subsequent uninstaller.
!define MUI_PAGE_HEADER_TEXT "$(AGInstalling)"
!define MUI_PAGE_HEADER_SUBTEXT "$(AGInstallHint)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW AGWorkingCue
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE AGStoppedCue
!define MUI_INSTFILESPAGE_ABORTHEADER_TEXT "$(AGStopped)"
!define MUI_INSTFILESPAGE_ABORTHEADER_SUBTEXT "$(AGStopHint)"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNSET MUI_INSTFILESPAGE_ABORTHEADER_TEXT
!insertmacro MUI_UNSET MUI_INSTFILESPAGE_ABORTHEADER_SUBTEXT

; VI-02610–02611. Only the real finish page may offer to open the app.
!define MUI_FINISHPAGE_TITLE "$(AGInstalled)"
!define MUI_FINISHPAGE_TEXT "$(AGFinishHint)"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${AGEDITION}.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_RUN_TEXT "$(AGRun)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW AGFinishCue
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

; Keep NSIS's own abort/retry/ignore choices and omit the raw target name.
LangString ^FileError ${LANG_ENGLISH} "Setup cannot write a file. Close the app and choose Retry. Abort stops setup. Skipping a required file will fail verification."
LangString ^FileError ${LANG_SIMPCHINESE} "无法写入文件。请关闭应用后选择“重试”。选择“中止”可停止安装。跳过必要文件将导致验证失败。"
LangString ^FileError_NoIgnore ${LANG_ENGLISH} "Setup cannot write a file. Close the app and choose Retry, or cancel setup."
LangString ^FileError_NoIgnore ${LANG_SIMPCHINESE} "无法写入文件。请关闭应用后选择“重试”，或取消安装。"

!macro AGCopy KEY EN ZH
  LangString ${KEY} ${LANG_ENGLISH} "${EN}"
  LangString ${KEY} ${LANG_SIMPCHINESE} "${ZH}"
  !define ${KEY}_EN "${EN}"
  !define ${KEY}_ZH "${ZH}"
  Var AGUI_${KEY}
!macroend

!macro AGBind KEY
  StrCpy $AGUI_${KEY} "${${KEY}_EN}"
  StrCmp $LANGUAGE ${LANG_SIMPCHINESE} 0 +2
  StrCpy $AGUI_${KEY} "${${KEY}_ZH}"
!macroend

!ifdef AG_EMPLOYEE
!insertmacro AGCopy AGManagedWelcome "Install AG Desktop" "安装 AG Desktop"
!insertmacro AGCopy AGManagedIntro "For this account only. Quit AG before installing.$\r$\nYour device registration and local sessions are kept." "仅为当前 Windows 用户安装。请先退出员工版。$\r$\n设备注册、设置和本机会话会保留。"
!insertmacro AGCopy AGManagedNotEmpty "Setup could not confirm the employee installation. Keep your files and contact support." "无法确认已有员工版的安装信息。请保留文件并联系支持。"
!else
!insertmacro AGCopy AGWelcome "Install AG Desktop" "安装 AG Desktop"
!insertmacro AGCopy AGIntro "For this account only. Quit AG before installing.$\r$\nYour settings, account and local sessions are kept." "仅为当前 Windows 用户安装。请先退出个人版。$\r$\n账户、设置和本机会话会保留。"
!insertmacro AGCopy AGNotEmpty "Setup could not confirm the personal installation. Keep your files and contact support." "无法确认已有个人版的安装信息。请保留文件并联系支持。"
!endif
!insertmacro AGCopy AGInstalling "Installing" "正在安装"
!insertmacro AGCopy AGInstallHint "Keep this window open." "请保持此窗口打开。"
!insertmacro AGCopy AGPreparing "Preparing" "正在准备"
!insertmacro AGCopy AGVerifying "Verifying" "正在验证"
!insertmacro AGCopy AGFinalizing "Finishing installation" "正在完成安装"
!insertmacro AGCopy AGStopped "Installation stopped" "安装已停止"
!insertmacro AGCopy AGStopHint "Follow the warning before retrying." "请按警告提示处理后再重试。"
!insertmacro AGCopy AGInstalled "AG Desktop is ready" "AG Desktop 已安装"
!insertmacro AGCopy AGFinishHint "Select the box to open the app when you finish." "勾选下方选项，完成后即可打开应用。"
!insertmacro AGCopy AGRun "Open AG when finished" "完成后打开 AG"
LangString un.AGClose ${LANG_ENGLISH} "Removal stopped. Close ${AGDISPLAY} and retry. If its registration or shortcut has changed, keep your files and contact support."
LangString un.AGClose ${LANG_SIMPCHINESE} "卸载已停止。请关闭 ${AGDISPLAY} 后重试。若安装记录或快捷方式已更改，请保留文件并联系支持。"
LangString un.AGIncomplete ${LANG_ENGLISH} "Removal could not be confirmed. Keep the remaining files and shortcut and contact support."
LangString un.AGIncomplete ${LANG_SIMPCHINESE} "无法确认卸载是否完成。请保留剩余文件和快捷方式并联系支持。"
!insertmacro AGCopy AGTooLong "The installation location is too long. Nothing was installed." "安装位置过长。未安装任何文件。"
!insertmacro AGCopy AGBusy "Quit AG Desktop and close any open application files, then retry." "请退出 AG Desktop 并关闭占用的程序文件，然后重试。"
!insertmacro AGCopy AGWriteFailed "Setup could not verify the installation. Check permissions and free space before retrying." "无法验证安装结果。请检查权限和可用空间后重试。"
!insertmacro AGCopy AGShellFailed "Setup could not register the app. Keep your files and contact support." "应用注册失败。请保留文件并联系支持。"
!insertmacro AGCopy AGIncomplete "Setup could not confirm recovery. Keep all files and shortcuts and contact support." "无法确认恢复结果。请保留所有文件和快捷方式并联系支持。"
!ifndef AGMAXINSTDIR
!define AGMAXINSTDIR 66
!endif
!if ${AGMAXINSTDIR} > 66
!error "Review the installation path budget"
!endif

Function .onInit
  IfSilent ready
  InitPluginsDir
  File "/oname=$PLUGINSDIR\ag-type.ttf" "${AGUIFONT}"
  System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\ag-type.ttf", i 0x30, p 0)'
  ; NSIS selects the UI language. The welcome page can switch it in place.
  StrCmp $LANGUAGE ${LANG_SIMPCHINESE} ready
  StrCpy $LANGUAGE ${LANG_ENGLISH}
  ready:
  Call AGSetLanguage
FunctionEnd

Function .onGUIEnd
  System::Call 'gdi32::RemoveFontResourceExW(w "$PLUGINSDIR\ag-type.ttf", i 0x30, p 0)'
FunctionEnd

!include "${__FILEDIR__}\setup-layout.nsh"

Var AGFiles
Var AGDirs
Var AGProvider
Var AGBuffer
Var AGInfo
Var AGRegistered
Var AGOtherRoot
Var AGOtherId
Var AGOtherPath
Var AGForeignRoot
Var AGForeignId
Var AGForeignPath
Var AGIncomplete
Var AGWritten
Var AGKey
Var AGStamp
Var AGKept
Var AGNext
Var AGPrivateRoot
Var AGChanges
Var AGLink
Var AGLinkId
Var AGProbe
Var AGMenuDir
Var AGMenuId
Var AGPeerRoot
Var AGPeerLink
Var AGPeerExe
Var AGPeerHandle

!include "${__FILEDIR__}\setup-replace.nsh"

Section
  !include "${FILELIST}"
  !define AG_PHASE Prepare
  !include "${__FILEDIR__}\setup-phase.nsh"
  SetShellVarContext current
  SetRegView 64
  ; The destination limit applies even when Windows long paths are enabled.
  StrLen $0 $INSTDIR
  StrCpy $1 ${AGMAXINSTDIR}
  IntCmp $0 $1 fits fits
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGTooLong" /SD IDOK
  SetErrorLevel 2
  Abort

  fits:
  IfFileExists "$INSTDIR\*.*" occupied
  Call AGAvailable
  IfErrors occupied
  Goto empty
  occupied:
  IfSilent refused
  Call AGPrepareReplace
  IfErrors replaceFailed
  Goto reserved
  refused:
  MessageBox MB_ICONSTOP|MB_OK "${AG_OCCUPIED}" /SD IDOK
  SetErrorLevel 2
  Abort

  empty:
  Call AGStart
  IfErrors writeFailed
  reserved:
  Call AGRoot
  IfErrors writeFailed
  !insertmacro AGDirectories "" writeFailed
  SetOverwrite off
  !define AG_PHASE Copy
  !include "${__FILEDIR__}\setup-phase.nsh"
  !insertmacro AGExtract
  ; File can silently skip entries. Hold verified bytes through publication.
  !define AG_PHASE Verify
  !include "${__FILEDIR__}\setup-phase.nsh"
  !insertmacro AGVerify "" writeFailed
  !define AG_PHASE Finalize
  !include "${__FILEDIR__}\setup-phase.nsh"
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors writeFailed
  InitPluginsDir
  IfErrors writeFailed
  WriteUninstaller "$PLUGINSDIR\Uninstall.exe"
  IfErrors writeFailed
  StrCpy $0 "$PLUGINSDIR\Uninstall.exe"
  StrCpy $1 "$INSTDIR\Uninstall.exe"
  Call AGPublish
  IfErrors writeFailed
  IfSilent done
  !define AG_PHASE Register
  !include "${__FILEDIR__}\setup-phase.nsh"
  StrCmp $AGOriginal "" fresh
  Call AGCommitReplace
  IfErrors replaceFailed
  Goto registered
  fresh:
  ; Create the reference in private storage. AGRegister owns the new
  ; public link by exclusive handle until registration has been verified.
  CreateShortCut "$PLUGINSDIR\${AGEDITION}.lnk" "$INSTDIR\${AGEDITION}.exe" "" "$INSTDIR\${AGEDITION}.exe" 0 SW_SHOWNORMAL "" "AG_>"
  IfErrors shellFailed
  Call AGRegister
  IfErrors shellFailed
  registered:
  !define AG_PHASE Release
  !include "${__FILEDIR__}\setup-phase.nsh"
  Goto done

  replaceFailed:
  StrCmp $AGReplaceResult 4 incomplete
  StrCmp $AGIncomplete 1 incomplete
  StrCmp $AGReplaceResult 3 0 refused
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGBusy" /SD IDOK
  Goto stop
  shellFailed:
  Call AGFinish
  StrCmp $AGIncomplete 1 incomplete
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGShellFailed" /SD IDOK
  Goto stop
  writeFailed:
  Call AGFinish
  StrCmp $AGIncomplete 1 incomplete
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGWriteFailed" /SD IDOK
  Goto stop
  incomplete:
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGIncomplete" /SD IDOK
  stop:
  SetErrorLevel 2
  Abort
  done:
  Call AGFinish
  StrCmp $AGIncomplete 1 incomplete
  !define AG_PHASE Complete
  !include "${__FILEDIR__}\setup-phase.nsh"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  StrLen $0 $INSTDIR
  IntCmp $0 ${AGMAXINSTDIR} fits fits failed
  fits:
  Call un.AGStart
  IfErrors failed
  Call un.AGOwnership
  IfErrors failed
  Call un.AGRoot
  IfErrors failed
  !insertmacro AGDirectories "un." failed
  ; Compare the installed recovery executable to NSIS's running temporary copy.
  StrCpy $0 $EXEPATH
  Call un.AGReference
  IfErrors failed
  StrCpy $0 "$INSTDIR\Uninstall.exe"
  Call un.AGFile
  IfErrors failed
  !ifdef AGLOG
    ; Reserve the sole mutable name before the long payload walk. Never
    ; pick up a file that appeared after the initial absent result.
    StrCpy $0 "$INSTDIR\${AGLOG}"
    Call un.AGDiagnostic
    IfErrors failed
  !endif
  !insertmacro AGVerify "un." failed

  ; No file disposition is changed until every handle and owner is checked.
  Call un.AGRevalidate
  IfErrors failed
  StrCpy $0 1
  Call un.AGDisposition
  IfErrors rollback
  Call un.AGRevalidate
  IfErrors rollback
  StrCmp $AGRegistered 1 0 commit
  ; Delete only the held key. Never reopen a replacement by name.
  System::Call 'ntdll::NtDeleteKey(p $AGKey)i.r0'
  StrCmp $0 0 commit
  rollback:
  StrCpy $0 0
  Call un.AGDisposition
  Goto failed
  commit:
  Call un.AGCloseKey
  Call un.AGCloseFiles
  ; First sweep with every parent pinned. The second sweep uses the
  ; retained pins and stops at the first pruned component of each branch.
  StrCpy $AGNext "*"
  Call un.AGReadback
  Push ""
  StrCpy $AGKept 0
  !insertmacro AGPrune
  StrCpy $0 $INSTDIR
  Call un.AGPruneFolder
  Pop $AGNext
  Call un.AGWatchRetained
  Call un.AGReadback
  drain:
  StrCmp $AGNext "" checked
  StrCpy $AGIncomplete 1
  Pop $AGNext
  Goto drain
  checked:
  Call un.AGReleaseKept
  StrCmp $AGRegistered 1 0 finish
  Call un.AGAbsent
  IfErrors 0 finish
  StrCpy $AGIncomplete 1
  finish:
  Call un.AGConfirmNames
  Call un.AGFinish
  StrCmp $AGIncomplete 1 incomplete
  Goto done
  failed:
  Call un.AGCloseKey
  Call un.AGFinish
  StrCmp $AGIncomplete 1 incomplete
  MessageBox MB_ICONSTOP|MB_OK "$(un.AGClose)" /SD IDOK
  Goto stop
  incomplete:
  MessageBox MB_ICONSTOP|MB_OK "$(un.AGIncomplete)" /SD IDOK
  stop:
  SetErrorLevel 2
  Abort
  done:
SectionEnd

Function un.AGReadback
  !insertmacro AGReadback
  Call un.AGConfirmPrivate
  StrCmp $AGRegistered 1 0 done
  StrCpy $0 "$SMPROGRAMS\${AGEDITION}.lnk"
  Call un.AGCheckGone
  done:
FunctionEnd

!include "${__FILEDIR__}\setup-guard.nsh"
