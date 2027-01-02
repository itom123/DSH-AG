Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestLongPathAware true
; The payload is packed already. Solid mode would pack it a second time.
SetCompressor lzma
SetCompressorDictSize 32
SetDatablockOptimize on
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${VERSION}.0"
; Only the compiler selects an edition. Never accept names from setup arguments.
!ifdef AG_EMPLOYEE
!define AGEDITION "AG Desktop Managed"
!define AGDISPLAY "AG_> (Managed)"
Name "${AGDISPLAY}"
InstallDir "$LOCALAPPDATA\Programs\AG Desktop Managed"
VIAddVersionKey "ProductName" "${AGDISPLAY}"
!else
!define AGEDITION "AG Desktop"
!define AGDISPLAY "AG_>"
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

; NSIS writes this label again after each page change, over any other text. It
; is what a screen reader says, so it follows the language and the stopped page.
Var AGCancelText
LangString ^CancelBtn ${LANG_ENGLISH} "$AGCancelText"
LangString ^CancelBtn ${LANG_SIMPCHINESE} "$AGCancelText"
LangString un.AGCancel ${LANG_ENGLISH} "&Cancel"
LangString un.AGCancel ${LANG_SIMPCHINESE} "取消(&C)"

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

Function un.onInit
  StrCpy $AGCancelText "$(un.AGCancel)"
FunctionEnd

Function .onGUIEnd
  System::Call 'gdi32::RemoveFontResourceExW(w "$PLUGINSDIR\ag-type.ttf", i 0x30, p 0)'
FunctionEnd

!include "${__FILEDIR__}\setup-helper.nsh"
!include "${__FILEDIR__}\setup-layout.nsh"

!insertmacro AGRunner ""
!insertmacro AGRunner "un."

; What a later setup has to recognize. See installer.mjs.
!ifdef AGUNINSTALLER
  !uninstfinalize 'cmd /d /c copy /y /b "%1" "${AGUNINSTALLER}" >nul' = 0
!endif

; A silent setup is a trial: a new folder, without shortcut or registration.
Section
  ; The length limit applies even where Windows allows long paths.
  StrLen $0 $INSTDIR
  IntCmp $0 ${AGMAXINSTDIR} fits fits
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGTooLong" /SD IDOK
  Goto stop
  fits:
  StrCpy $AGStep 1
  StrCpy $AGPart 0
  Call AGReport
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  ClearErrors
  File "/oname=ag-setup.exe" "${AGINSTALL}"
  SetCompress off
  File "/oname=payload.bin" "${AGPAYLOAD}"
  SetCompress auto
  WriteUninstaller "$PLUGINSDIR\Uninstall.exe"
  IfErrors failed
  StrCpy $AGCommand 'install "$INSTDIR" "$PLUGINSDIR\Uninstall.exe"'
  IfSilent 0 +2
  StrCpy $AGCommand 'trial "$INSTDIR" "$PLUGINSDIR\Uninstall.exe"'
  Call AGRun
  Delete "$PLUGINSDIR\payload.bin"
  StrCmp $AGResult 0 done
  StrCmp $AGResult 2 refused
  StrCmp $AGResult 3 busy
  StrCmp $AGResult 4 0 failed
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGIncomplete" /SD IDOK
  Goto stop
  refused:
  MessageBox MB_ICONSTOP|MB_OK "${AG_OCCUPIED}" /SD IDOK
  Goto stop
  busy:
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGBusy" /SD IDOK
  Goto stop
  failed:
  MessageBox MB_ICONSTOP|MB_OK "$AGUI_AGWriteFailed" /SD IDOK
  stop:
  Call AGLeave
  SetErrorLevel 2
  Abort
  done:
  ; The finish page opens the app from here, not from the temporary folder.
  SetOutPath "$INSTDIR"
SectionEnd

Section "Uninstall"
  SetDetailsPrint none
  ShowWindow $mui.InstFilesPage.Text ${SW_HIDE}
  InitPluginsDir
  ; Also leaves the program folder, which cannot be moved while it is current.
  SetOutPath "$PLUGINSDIR"
  ClearErrors
  File "/oname=ag-setup.exe" "${AGREMOVE}"
  IfErrors failed
  StrCpy $AGCommand 'remove "$INSTDIR" "$EXEPATH"'
  Call un.AGRun
  StrCmp $AGResult 0 done
  StrCmp $AGResult 4 0 failed
  MessageBox MB_ICONSTOP|MB_OK "$(un.AGIncomplete)" /SD IDOK
  Goto stop
  failed:
  MessageBox MB_ICONSTOP|MB_OK "$(un.AGClose)" /SD IDOK
  stop:
  Call un.AGLeave
  SetErrorLevel 2
  Abort
  done:
  Call un.AGLeave
SectionEnd
