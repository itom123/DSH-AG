; One page-owned signature, one accessible status and one optional ETA.
; MUI still owns the navigation row, cancel confirmation and launch checkbox.
!define /ifndef STM_SETIMAGE 0x172
Var AGPage
Var AGTop
Var AGToggle
Var AGBar
Var AGPoint
Var AGOrigin
Var AGMode
Var AGAction
Var AGCancelArt
Var AGSwitchArt
Var AGWidth
Var AGHeight
Var AGContrast
Var AGMotion
Var AGPageError
Var AGPlate
Var AGSheet
Var AGFrame
Var AGArtW
Var AGArtH
Var AGX
Var AGY
Var AGW
Var AGH
Var AGFont
Var AGSmall
Var AGStrong
Var AGHeading
Var AGHint
Var AGCaption
Var AGStage
Var AGTarget
Var AGTotal
Var AGCount
Var AGWorkerStep
Var AGPairTotal
Var AGApplyTotal
Var AGWorkDone
Var AGWorkTotal
Var AGSampleTick
Var AGSampleCount
Var AGPriorRate
Var AGRate
Var AGSampleDone
Var AGSampleTotal
Var AGInterval
Var AGDelta
Var AGBound
Var AGPending
Var AGNextSize
Var AGPercent
Var AGLastPercent
Var AGStartTick
Var AGNow
Var AGRemain
Var AGEstimate
Var AGLastHint
Var AGPose
Var AGLastPose
Var AGVisible
Var AGLastCaption

!insertmacro AGCopy AGSwitch "简体中文" "English"
!insertmacro AGCopy AGGo "&Install" "安装(&I)"
!insertmacro AGCopy AGDismiss "&Cancel" "取消(&C)"
!insertmacro AGCopy AGCloseButton "&Close" "关闭(&C)"
!insertmacro AGCopy AGDone "&Finish" "完成(&F)"
!ifdef AG_EMPLOYEE
!insertmacro AGCopy AGEditionTitle "Employee    v${VERSION}" "员工版    v${VERSION}"
!else
!insertmacro AGCopy AGEditionTitle "Personal    v${VERSION}" "个人版    v${VERSION}"
!endif
!insertmacro AGCopy AGEstimating "Estimating time for this step…" "正在估算本阶段时间…"
!insertmacro AGCopy AGSoon "This step · under a minute left" "本阶段预计还需不到 1 分钟"
!insertmacro AGCopy AGPair "Checking both copies" "正在核对新旧文件"
!insertmacro AGCopy AGApplying "Applying changes" "正在应用更改"
!insertmacro AGCopy AGSaving "Saving changes" "正在保存更改"
!insertmacro AGCopy AGCleaning "Releasing temporary files" "正在释放临时文件"
!insertmacro AGCopy AGLarge "Verifying a large file" "正在验证大文件"

!macro AGPageBegin
  StrCpy $AGPageError 0
  IfErrors 0 +2
  StrCpy $AGPageError 1
!macroend
!macro AGPageEnd
  ClearErrors
  StrCmp $AGPageError 1 0 +2
  SetErrors
!macroend

Function AGMeasurePage
  Push $0
  Push $1
  Push $2
  StrCpy $AGWidth 0
  StrCpy $AGContrast 1
  StrCpy $AGMotion 0
  System::Alloc 16
  Pop $2
  StrCmp $2 0 done
  System::Call 'user32::GetClientRect(p $AGPage, p r2)i.r0'
  StrCmp $0 0 free
  System::Call '*$2(i, i, i.r0, i.r1)'
  IntCmp $0 0 free free
  IntCmp $1 0 free free
  StrCpy $AGWidth $0
  StrCpy $AGHeight $1
  !define /math AG_HC_SIZE ${NSIS_PTR_SIZE} + 8
  System::Call '*$2(i ${AG_HC_SIZE}, i 0, p 0)'
  System::Call 'user32::SystemParametersInfoW(i 0x42, i ${AG_HC_SIZE}, p r2, i 0)i.r0'
  StrCmp $0 0 free
  System::Call '*$2(i, i.r1, p)'
  IntOp $AGContrast $1 & 1
  StrCmp $AGContrast 0 0 free
  System::Call 'user32::SystemParametersInfoW(i 0x1042, i 0, *i.r1, i 0)i.r0'
  StrCmp $0 0 free
  StrCpy $AGMotion $1
  free:
  System::Free $2
  done:
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro AGFont HANDLE DIVISOR WEIGHT
  IntOp $AGH $AGHeight / -${DIVISOR}
  IntCmp $AGH -14 +2 +2 0
  StrCpy $AGH -14
  System::Call 'gdi32::CreateFontW(i $AGH, i 0, i 0, i 0, i ${WEIGHT}, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "AG Setup Mono")p.s'
  Pop ${HANDLE}
!macroend

!macro AGPlace CONTROL X Y WIDTH HEIGHT
  IntOp $AGX $AGWidth * ${X}
  IntOp $AGX $AGX / 1000
  IntOp $AGY $AGHeight * ${Y}
  IntOp $AGY $AGY / 1000
  IntOp $AGW $AGWidth * ${WIDTH}
  IntOp $AGW $AGW / 1000
  IntOp $AGH $AGHeight * ${HEIGHT}
  IntOp $AGH $AGH / 1000
  System::Call 'user32::SetWindowPos(p ${CONTROL}, p 0, i $AGX, i $AGY, i $AGW, i $AGH, i 0x54)'
!macroend

!macro AGText HANDLE ID FONT STYLE
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i ${STYLE}, i 0, i 0, i 1, i 1, p $AGPage, p ${ID}, p 0, p 0)p.s'
  Pop ${HANDLE}
  SendMessage ${HANDLE} ${WM_SETFONT} ${FONT} 0
  StrCmp $AGContrast 0 0 +2
  SetCtlColors ${HANDLE} "141414" "ffffff"
!macroend

; Stage delta changes only the clip rectangle. Always compose the entire
; bitmap offscreen and publish once. The old image stays alive until swapped.
Function AGDraw
  StrCmp $AGSheet 0 done
  StrCmp $AGPlate 0 done
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  System::Call 'user32::GetDC(p $AGPlate)p.r0'
  StrCmp $0 0 restore
  System::Call 'gdi32::CreateCompatibleDC(p r0)p.r1'
  StrCmp $1 0 release
  System::Call 'gdi32::CreateCompatibleDC(p r0)p.r2'
  StrCmp $2 0 source
  System::Call 'gdi32::CreateCompatibleBitmap(p r0, i $AGArtW, i $AGArtH)p.r3'
  StrCmp $3 0 dest
  System::Call 'gdi32::SelectObject(p r1, p $AGSheet)p.r4'
  System::Call 'gdi32::SelectObject(p r2, p r3)p.r5'
  System::Call 'gdi32::SetStretchBltMode(p r2, i 4)'
  System::Call 'gdi32::SetBrushOrgEx(p r2, i 0, i 0, p 0)'
  ; Use one DDB alpha convention throughout. WHITENESS sets alpha to FF
  ; while an RGB StretchBlt and GDI text leave it at zero.
  System::Call 'gdi32::StretchBlt(p r2, i 0, i 0, i $AGArtW, i $AGArtH, p r1, i 616, i 0, i 16, i 16, i 0xcc0020)'
  IntOp $6 $AGPose * 160
  ; 64 Studio + 13 clear + two 18-unit JetBrains Mono advances.
  IntOp $7 $AGArtH * 113
  IntOp $7 $7 / 40
  IntOp $8 $AGArtH * 18
  IntOp $8 $8 / 40
  IntOp $AGBar $AGArtW - $7
  IntOp $AGBar $AGBar - $8
  IntOp $AGBar $AGBar - $8
  StrCpy $AGOrigin $AGBar
  IntOp $AGBar $AGBar * $AGPercent
  IntOp $AGBar $AGBar / 100
  IntOp $AGOrigin $AGOrigin - $AGBar
  IntOp $AGOrigin $AGOrigin / 2
  System::Call 'gdi32::StretchBlt(p r2, i $AGOrigin, i 0, i r7, i $AGArtH, p r1, i 0, i r6, i 452, i 160, i 0xcc0020)i.r9'
  StrCmp $9 0 detach
  IntOp $7 $7 + $AGOrigin
  IntOp $AGBar $AGBar + $8
  IntOp $AGPoint $7 + $AGBar
  System::Call 'gdi32::StretchBlt(p r2, i $AGPoint, i 0, i r8, i $AGArtH, p r1, i 524, i r6, i 72, i 160, i 0xcc0020)i.r9'
  StrCmp $9 0 detach
  IntOp $8 $AGArtH / 20
  IntOp $7 $7 + $8
  IntOp $AGPoint $AGPoint - $8
  IntOp $8 $AGArtH * 32
  IntOp $8 $8 / 40
  IntOp $6 $AGArtH * 35
  IntOp $6 $6 / 40
  System::Call 'gdi32::IntersectClipRect(p r2, i r7, i r8, i $AGPoint, i r6)'
  StrCpy $6 0x3fa0f9
  StrCmp $AGContrast 0 +2
  StrCpy $6 0
  System::Call 'gdi32::CreateSolidBrush(i r6)p.r6'
  System::Call 'gdi32::SelectObject(p r2, p r6)p.r7'
  System::Call 'gdi32::PatBlt(p r2, i 0, i 0, i $AGArtW, i $AGArtH, i 0xf00021)i.r9'
  System::Call 'gdi32::SelectObject(p r2, p r7)'
  System::Call 'gdi32::DeleteObject(p r6)'
  detach:
  System::Call 'gdi32::SelectObject(p r1, p r4)'
  System::Call 'gdi32::SelectObject(p r2, p r5)'
  StrCmp $9 0 discard
  SendMessage $AGPlate ${STM_SETIMAGE} 0 $3 $7
  StrCpy $AGFrame $3
  StrCmp $7 0 dest
  System::Call 'gdi32::DeleteObject(p r7)'
  Goto dest
  discard:
  System::Call 'gdi32::DeleteObject(p r3)'
  dest:
  System::Call 'gdi32::DeleteDC(p r2)'
  source:
  System::Call 'gdi32::DeleteDC(p r1)'
  release:
  System::Call 'user32::ReleaseDC(p $AGPlate, p r0)'
  restore:
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  done:
FunctionEnd

; Keep the dialog, focus order, accessible button names and WM_COMMAND
; routing. In contrast mode Windows also paints its non-client area.
Function AGWindow
  Push $0
  Push $1
  Push $2
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT)i.r0'
  IntCmp $0 0 legacy legacy sized
  legacy:
  StrCpy $0 96
  sized:
  System::Call 'kernel32::MulDiv(i 640, i r0, i 96)i.r1'
  System::Call 'user32::GetSystemMetrics(i 0)i.r2'
  IntOp $2 $2 * 9
  IntOp $2 $2 / 10
  IntCmp $1 $2 +2 +2
  StrCpy $1 $2
  System::Call 'user32::GetSystemMetrics(i 1)i.r2'
  IntOp $2 $2 * 14
  IntOp $2 $2 / 10
  IntCmp $1 $2 +2 +2
  StrCpy $1 $2
  StrCpy $AGWidth $1
  System::Call 'kernel32::MulDiv(i r1, i 618, i 1000)i.s'
  Pop $AGHeight
  StrCmp $AGContrast 0 0 center
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -16)i.r0'
  IntOp $0 $0 & 0xff3bffff
  System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -16, i r0)'
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20)i.r0'
  IntOp $0 $0 & 0xfffffcfe
  System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'

  SetCtlColors $HWNDPARENT "" "ffffff"
  center:
  System::Call 'user32::GetSystemMetrics(i 0)i.r1'
  System::Call 'user32::GetSystemMetrics(i 1)i.r2'
  IntOp $1 $1 - $AGWidth
  IntOp $1 $1 / 2
  IntOp $2 $2 - $AGHeight
  IntOp $2 $2 / 2
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r1, i r2, i $AGWidth, i $AGHeight, i 0x34)'
  Call AGMeasurePageParent
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function AGMeasurePageParent
  Push $AGPage
  StrCpy $AGPage $HWNDPARENT
  Call AGMeasurePage
  Pop $AGPage
FunctionEnd

; A real BUTTON owns the accessible name, focus, mnemonic, Enter and
; pressed state. Replace just its face and remove the beveled outer rim.
!macro AGButton HANDLE BMP TEXT X Y W H INK
  SendMessage ${HANDLE} ${WM_SETFONT} $AGFont 0
  SendMessage ${HANDLE} ${WM_SETTEXT} 0 "STR:${TEXT}"
  !insertmacro AGPlace ${HANDLE} ${X} ${Y} ${W} ${H}
  StrCmp $AGContrast 0 0 normal${BMP}
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  System::Call 'user32::GetDC(p ${HANDLE})p.r0'
  System::Call 'gdi32::CreateCompatibleDC(p r0)p.r1'
  System::Call 'gdi32::CreateCompatibleBitmap(p r0, i $AGW, i $AGH)p.r2'
  System::Call 'gdi32::SelectObject(p r1, p r2)p.r3'
  System::Call 'gdi32::SelectObject(p r1, p $AGFont)p.r4'
  !if ${INK} == 1
    System::Call 'gdi32::PatBlt(p r1, i 0, i 0, i $AGW, i $AGH, i 0x42)'
    System::Call 'gdi32::SetTextColor(p r1, i 0xffffff)'
  !else
    System::Call 'gdi32::PatBlt(p r1, i 0, i 0, i $AGW, i $AGH, i 0xf00021)'
    System::Call 'gdi32::SetTextColor(p r1, i 0x161616)'
  !endif
  System::Call 'gdi32::SetBkMode(p r1, i 1)'
  System::Call '*(i 0, i 0, i $AGW, i $AGH)p.r5'
  System::Call 'user32::DrawTextW(p r1, w "${TEXT}", i -1, p r5, i 0x25)i.r6'
  System::Free $5
  System::Call 'gdi32::SelectObject(p r1, p r4)'
  System::Call 'gdi32::SelectObject(p r1, p r3)'
  System::Call 'gdi32::DeleteDC(p r1)'
  System::Call 'user32::ReleaseDC(p ${HANDLE}, p r0)'
  StrCmp $2 0 restore${BMP}
  StrCmp $6 0 discard${BMP}
  System::Call 'uxtheme::SetWindowTheme(p ${HANDLE}, w "", w "")'
  System::Call 'user32::GetWindowLongW(p ${HANDLE}, i -16)i.r0'
  IntOp $0 $0 | 0x8080
  System::Call 'user32::SetWindowLongW(p ${HANDLE}, i -16, i r0)'
  SendMessage ${HANDLE} 0xf7 0 $2 $3
  StrCpy $${BMP} $2
  IntOp $0 $AGW - 3
  IntOp $1 $AGH - 3
  System::Call 'gdi32::CreateRectRgn(i 3, i 3, i r0, i r1)p.r4'
  System::Call 'user32::SetWindowRgn(p ${HANDLE}, p r4, i 1)i.r5'
  StrCmp $5 0 0 +2
  System::Call 'gdi32::DeleteObject(p r4)'
  StrCmp $3 0 restore${BMP}
  StrCpy $2 $3
  discard${BMP}:
  System::Call 'gdi32::DeleteObject(p r2)'
  restore${BMP}:
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  normal${BMP}:
!macroend

Function AGSetLanguage
  !ifdef AG_EMPLOYEE
    !insertmacro AGBind AGManagedWelcome
    !insertmacro AGBind AGManagedIntro
    !insertmacro AGBind AGManagedNotEmpty
  !else
    !insertmacro AGBind AGWelcome
    !insertmacro AGBind AGIntro
    !insertmacro AGBind AGNotEmpty
  !endif
  !insertmacro AGBind AGInstalling
  !insertmacro AGBind AGInstallHint
  !insertmacro AGBind AGPreparing
  !insertmacro AGBind AGVerifying
  !insertmacro AGBind AGFinalizing
  !insertmacro AGBind AGStopped
  !insertmacro AGBind AGStopHint
  !insertmacro AGBind AGInstalled
  !insertmacro AGBind AGFinishHint
  !insertmacro AGBind AGRun
  !insertmacro AGBind AGTooLong
  !insertmacro AGBind AGBusy
  !insertmacro AGBind AGWriteFailed
  !insertmacro AGBind AGShellFailed
  !insertmacro AGBind AGIncomplete
  !insertmacro AGBind AGSwitch
  !insertmacro AGBind AGGo
  !insertmacro AGBind AGDismiss
  !insertmacro AGBind AGCloseButton
  !insertmacro AGBind AGDone
  !insertmacro AGBind AGEditionTitle
  !insertmacro AGBind AGEstimating
  !insertmacro AGBind AGSoon
  !insertmacro AGBind AGPair
  !insertmacro AGBind AGApplying
  !insertmacro AGBind AGSaving
  !insertmacro AGBind AGCleaning
  !insertmacro AGBind AGLarge
FunctionEnd

Function AGWelcomeText
  Call AGSetLanguage
  SendMessage $AGTop ${WM_SETTEXT} 0 "STR:$AGUI_AGEditionTitle"
  !ifdef AG_EMPLOYEE
    SendMessage $AGHeading ${WM_SETTEXT} 0 "STR:$AGUI_AGManagedWelcome"
    SendMessage $AGHint ${WM_SETTEXT} 0 "STR:$AGUI_AGManagedIntro"
  !else
    SendMessage $AGHeading ${WM_SETTEXT} 0 "STR:$AGUI_AGWelcome"
    SendMessage $AGHint ${WM_SETTEXT} 0 "STR:$AGUI_AGIntro"
  !endif
  !insertmacro AGButton $AGToggle AGSwitchArt "$AGUI_AGSwitch" 822 45 140 76 0
  !insertmacro AGButton $mui.Button.Cancel AGCancelArt "$AGUI_AGDismiss" 755 881 92 55 0
  !insertmacro AGButton $mui.Button.Next AGAction "$AGUI_AGGo" 862 881 92 55 1
FunctionEnd

Function AGChangeLanguage
  Pop $AGToggle
  !insertmacro AGPageBegin
  StrCmp $LANGUAGE ${LANG_ENGLISH} 0 english
  StrCpy $LANGUAGE ${LANG_SIMPCHINESE}
  Goto selected
  english:
  StrCpy $LANGUAGE ${LANG_ENGLISH}
  selected:
  Call AGWelcomeText
  !insertmacro AGPageEnd
FunctionEnd

Function AGCanvas
  ShowWindow $mui.Header.Background ${SW_HIDE}
  GetDlgItem $AGH $HWNDPARENT 1036
  ShowWindow $AGH ${SW_HIDE}
  ShowWindow $mui.Line.Standard ${SW_HIDE}
  ShowWindow $mui.Line.FullWindow ${SW_HIDE}
  ShowWindow $mui.Branding.Background ${SW_HIDE}
  ShowWindow $mui.Branding.Text ${SW_HIDE}
  ShowWindow $mui.Button.Back ${SW_HIDE}
  StrCmp $AGContrast 0 0 +2
  SetCtlColors $AGPage "" "ffffff"
  IntOp $AGH $AGHeight * 790
  IntOp $AGH $AGH / 1000
  System::Call 'user32::SetWindowPos(p $AGPage, p 0, i 0, i 0, i $AGWidth, i $AGH, i 0x10)'
  StrCmp $AGMode work plain
  !insertmacro AGText $AGTop 1718 $AGSmall 0x44000280
  SendMessage $AGTop ${WM_SETTEXT} 0 "STR:$AGUI_AGEditionTitle"
  !insertmacro AGPlace $AGTop 46 45 510 76
  plain:
  StrCpy $AGFrame 0
  StrCpy $AGPose 0
  StrCpy $AGPercent 100
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x4400020e, i 0, i 0, i 1, i 1, p $AGPage, p 1710, p 0, p 0)p.s'
  Pop $AGPlate
  ; The reference is 1:1 at 144 DPI. Keep the workspace's 14 px minimum
  ; on smaller displays and continue to follow larger system scales.
  System::Call 'kernel32::MulDiv(i $AGWidth, i 40, i 960)i.s'
  Pop $AGArtH
  IntCmp $AGArtH 40 +2 0 +2
  StrCpy $AGArtH 40
  System::Call 'kernel32::MulDiv(i $AGArtH, i 149, i 40)i.s'
  Pop $AGArtW
  StrCmp $AGMode work 0 compact
  IntOp $AGArtW $AGWidth * 618
  IntOp $AGArtW $AGArtW / 1000
  compact:
  IntOp $AGX $AGWidth - $AGArtW
  IntOp $AGX $AGX / 2
  IntOp $AGY $AGHeight * 381
  StrCmp $AGMode work 0 +2
  IntOp $AGY $AGHeight * 463
  IntOp $AGY $AGY / 1000
  IntOp $AGH $AGArtH / 2
  IntOp $AGY $AGY - $AGH
  System::Call 'user32::SetWindowPos(p $AGPlate, p 0, i $AGX, i $AGY, i $AGArtW, i $AGArtH, i 0x50)'
FunctionEnd

Function AGWelcomeCue
  !insertmacro AGPageBegin
  StrCpy $AGPage $mui.WelcomePage
  Call AGMeasurePage
  StrCmp $AGWidth 0 done
  Call AGWindow
  !insertmacro AGFont $AGFont 42 400
  !insertmacro AGFont $AGSmall 45 400
  !insertmacro AGFont $AGStrong 37 600
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\modern-wizard.bmp", i 0, i 0, i 0, i 0x2010)p.s'
  Pop $AGSheet
  ShowWindow $mui.WelcomePage.Image ${SW_HIDE}
  ShowWindow $mui.WelcomePage.Title ${SW_HIDE}
  ShowWindow $mui.WelcomePage.Text ${SW_HIDE}
  StrCpy $AGMode welcome
  Call AGCanvas
  Call AGDraw
  !insertmacro AGText $AGHeading 1712 $AGStrong 0x44000281
  !insertmacro AGText $AGHint 1715 $AGFont 0x44000081
  !insertmacro AGPlace $AGHeading 50 458 900 90
  !insertmacro AGPlace $AGHint 50 568 900 166
  StrCmp $AGContrast 0 0 +2
  SetCtlColors $AGHint "505050" "ffffff"
  ${NSD_CreateButton} 0 0 1 1 ""
  Pop $AGToggle
  ${NSD_OnClick} $AGToggle AGChangeLanguage
  Call AGWelcomeText
  done:
  !insertmacro AGPageEnd
FunctionEnd

Function AGDeleteFrame
  StrCmp $AGFrame 0 done
  System::Call 'gdi32::DeleteObject(p $AGFrame)'
  StrCpy $AGFrame 0
  done:
FunctionEnd

Function AGFinishCue
  !insertmacro AGPageBegin
  Call AGDeleteFrame
  StrCmp $AGWidth 0 done
  ShowWindow $AGHint ${SW_HIDE}
  StrCpy $AGMode finish
  StrCpy $AGPage $mui.FinishPage
  ShowWindow $mui.FinishPage.Image ${SW_HIDE}
  Call AGCanvas
  Call AGDraw
  ShowWindow $mui.Button.Cancel ${SW_HIDE}
  !insertmacro AGButton $mui.Button.Next AGAction "$AGUI_AGDone" 862 881 92 55 1
  IfRebootFlag done
  ShowWindow $mui.FinishPage.Title ${SW_HIDE}
  ShowWindow $mui.FinishPage.Text ${SW_HIDE}
  !insertmacro AGText $AGHeading 1712 $AGStrong 0x44000281
  SendMessage $AGHeading ${WM_SETTEXT} 0 "STR:$AGUI_AGInstalled"
  !insertmacro AGPlace $AGHeading 50 458 900 90
  SendMessage $mui.FinishPage.Run ${WM_SETTEXT} 0 "STR:$AGUI_AGRun"
  SendMessage $mui.FinishPage.Run ${WM_SETFONT} $AGFont 0
  StrCmp $LANGUAGE ${LANG_SIMPCHINESE} 0 english
  !insertmacro AGPlace $mui.FinishPage.Run 436 548 530 84
  Goto done
  english:
  !insertmacro AGPlace $mui.FinishPage.Run 397 548 570 84
  done:
  !insertmacro AGPageEnd
FunctionEnd

Function AGWorkingCue
  !insertmacro AGPageBegin
  Call AGDeleteFrame
  StrCpy $AGPage $mui.InstFilesPage
  ; Prevent the engine from exposing an individual file or output path.
  SetDetailsPrint none
  ShowWindow $mui.InstFilesPage.ProgressBar ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.Text ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.ShowLogButton ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.Log ${SW_HIDE}
  StrCmp $AGWidth 0 done
  Call muiPageLoadFullWindow
  StrCpy $AGMode work
  Call AGCanvas
  !insertmacro AGPlace $mui.Button.Next 1030 815 188 112
  !insertmacro AGButton $mui.Button.Cancel AGCancelArt "$AGUI_AGDismiss" 862 881 92 55 0
  StrCpy $AGPercent 0
  Call AGDraw
  !insertmacro AGText $AGHeading 1712 $AGFont 0x44000281
  !insertmacro AGText $AGHint 1715 $AGSmall 0x44000280
  StrCmp $AGContrast 0 0 +2
  SetCtlColors $AGHint "595959" "ffffff"
  SendMessage $AGHeading ${WM_SETTEXT} 0 "STR:$AGUI_AGPreparing"
  !insertmacro AGPlace $AGHeading 50 540 900 66
  System::Call 'user32::SetParent(p $AGHint, p $HWNDPARENT)'
  !insertmacro AGPlace $AGHint 46 873 755 72
  done:
  !insertmacro AGPageEnd
FunctionEnd

; A percentage counts finished operations only. The two inventory walks
; have equal cardinality and there are three checked publication boundaries.
!macro AGCheckpoint COUNT MIB
  IfSilent +4
  StrCpy $AGCount ${COUNT}
  StrCpy $AGNextSize ${MIB}
  Call AGReport
!macroend

Function AGResetEstimate
  System::Call 'kernel32::GetTickCount()i.s'
  Pop $AGStartTick
  StrCpy $AGSampleTick 0
  StrCpy $AGSampleCount 0
  StrCpy $AGPriorRate 0
  StrCpy $AGRate 0
FunctionEnd

Function AGPhaseStart
  StrCpy $AGCount 0
  StrCpy $AGNextSize 0
  Call AGResetEstimate
  ClearErrors
  Call AGReport
FunctionEnd

; Only the named step is estimated. Require two independent, recent
; intervals with comparable throughput. A stall or known large item
; discards the old estimate, without advancing the measured percent.
Function AGStepEstimate
  StrCpy $AGEstimate "$AGUI_AGEstimating"
  StrCpy $AGSampleDone $AGCount
  StrCpy $AGSampleTotal $AGTarget
  StrCmp $AGStage 3 0 measure
  ; Use the upper bound of this phase, never a rate from its predecessor.
  ; A commit is indivisible, so it has no extrapolated time.
  StrCmp $AGWorkerStep 0 done
  StrCmp $AGWorkerStep 3 done
  StrCpy $AGSampleDone $AGWorkDone
  StrCpy $AGSampleTotal $AGPairTotal
  StrCmp $AGWorkerStep 1 measure
  StrCpy $AGSampleTotal $AGApplyTotal
  StrCmp $AGWorkerStep 2 measure
  StrCpy $AGSampleTotal $AGWorkTotal
  measure:
  IntOp $AGPending $AGSampleTotal - $AGSampleDone
  IntCmp $AGPending 0 done done
  StrCmp $AGNextSize 0 0 reset
  IntOp $AGInterval $AGNow - $AGSampleTick
  IntCmp $AGInterval 9000 reset 0 reset
  IntOp $AGDelta $AGSampleDone - $AGSampleCount
  IntCmp $AGInterval 3000 sample estimate sample
  sample:
  IntCmp $AGDelta 32 rate reset rate
  rate:
  StrCpy $AGSampleTick $AGNow
  StrCpy $AGSampleCount $AGSampleDone
  StrCpy $AGPriorRate $AGRate
  System::Call 'kernel32::MulDiv(i $AGInterval, i 1000, i $AGDelta)i.s'
  Pop $AGRate
  estimate:
  IntCmp $AGPriorRate 0 done done
  IntCmp $AGRate 0 done done
  IntOp $AGBound $AGPriorRate * 3
  IntOp $AGBound $AGBound / 2
  IntCmp $AGRate $AGBound lower lower done
  lower:
  IntOp $AGBound $AGRate * 3
  IntOp $AGBound $AGBound / 2
  IntCmp $AGPriorRate $AGBound remaining remaining done
  remaining:
  System::Call 'kernel32::MulDiv(i $AGRate, i $AGPending, i 1000)i.s'
  Pop $AGRemain
  IntCmp $AGRemain 0 done done
  IntCmp $AGRemain 3600000 done minutes done
  minutes:
  IntCmp $AGRemain 45000 minuteText soon minuteText
  soon:
  StrCpy $AGEstimate "$AGUI_AGSoon"
  Return
  minuteText:
  IntOp $AGRemain $AGRemain + 59999
  IntOp $AGRemain $AGRemain / 60000
  StrCpy $AGEstimate "This step · about $AGRemain min left"
  StrCmp $LANGUAGE ${LANG_SIMPCHINESE} 0 +2
  StrCpy $AGEstimate "本阶段预计还需 $AGRemain 分钟"
  Return
  reset:
  StrCpy $AGSampleTick $AGNow
  StrCpy $AGSampleCount $AGSampleDone
  StrCpy $AGPriorRate 0
  StrCpy $AGRate 0
  done:
FunctionEnd

Function AGReport
  IfErrors preserve
  StrCmp $AGWidth 0 done
  StrCpy $AGVisible $AGCaption
  System::Call 'kernel32::GetTickCount()i.s'
  Pop $AGNow
  IntOp $AGNow $AGNow - $AGStartTick
  StrCmp $AGStage 2 0 estimate
  StrCmp $AGNextSize 0 +2
  StrCpy $AGVisible "$AGUI_AGLarge"
  estimate:
  Call AGStepEstimate
  IntOp $AGPercent $AGStage - 1
  IntOp $AGPercent $AGPercent * $AGTarget
  IntOp $AGPercent $AGPercent + $AGCount
  IntOp $AGPercent $AGPercent + $AGWorkDone
  IntOp $AGPercent $AGPercent * 100
  IntOp $AGPercent $AGPercent / $AGTotal
  StrCmp $AGPercent 100 0 +2
  StrCpy $AGEstimate ""
  StrCpy $AGVisible "$AGVisible     $AGPercent%"
  StrCmp $AGLastCaption $AGVisible hint
  SendMessage $AGHeading ${WM_SETTEXT} 0 "STR:$AGVisible"
  StrCpy $AGLastCaption $AGVisible
  hint:
  StrCmp $AGLastHint $AGEstimate pose
  SendMessage $AGHint ${WM_SETTEXT} 0 "STR:$AGEstimate"
  StrCpy $AGLastHint $AGEstimate
  pose:
  ; The worker never schedules a callback or changes position on a timer.
  ; A short burst follows measured checkpoints, with a solid final pose.
  StrCpy $AGPose 0
  StrCmp $AGMotion 0 paint
  StrCmp $AGNextSize 0 0 paint
  StrCmp $AGStage 3 paint
  IntCmp $AGNow 0 paint paint
  IntOp $AGPose $AGNow % 4800
  IntOp $AGPose $AGPose / 120
  IntCmp $AGPose 4 paint paint
  StrCpy $AGPose 0
  paint:
  StrCmp $AGLastPercent $AGPercent 0 draw
  StrCmp $AGLastPose $AGPose done
  draw:
  Call AGDraw
  StrCpy $AGLastPercent $AGPercent
  StrCpy $AGLastPose $AGPose
  done:
  ClearErrors
  Return
  preserve:
  SetErrors
FunctionEnd

Function AGStoppedCue
  !insertmacro AGPageBegin
  IfAbort stopped done
  stopped:
  ; After Abort, NSIS enables IDCANCEL. IDOK remains disabled.
  ShowWindow $mui.Button.Next ${SW_HIDE}
  !insertmacro AGButton $mui.Button.Cancel AGCancelArt "$AGUI_AGCloseButton" 862 881 92 55 1
  StrCpy $AGPose 0
  Call AGDraw
  SendMessage $AGHeading ${WM_SETTEXT} 0 "STR:$AGUI_AGStopped"
  SendMessage $AGHint ${WM_SETTEXT} 0 "STR:$AGUI_AGStopHint"
  done:
  !insertmacro AGPageEnd
FunctionEnd
