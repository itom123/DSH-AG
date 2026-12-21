; Section-only display directives. Preserve the pending NSIS error flag.
IfSilent agDisplayDone${AG_PHASE}
IfErrors agDisplayPreserve${AG_PHASE}
!if "${AG_PHASE}" == "Prepare"
  StrCpy $AGTarget ${AG_FILE_TOTAL}
  IntOp $AGTotal $AGTarget * 2
  IntOp $AGTotal $AGTotal + 3
  StrCpy $AGStage 1
  StrCpy $AGCaption "$AGUI_AGPreparing"
  Call AGPhaseStart
!else if "${AG_PHASE}" == "Copy"
  StrCpy $AGCaption "$AGUI_AGInstalling"
  Call AGPhaseStart
!else if "${AG_PHASE}" == "Verify"
  StrCpy $AGStage 2
  StrCpy $AGCaption "$AGUI_AGVerifying"
  Call AGPhaseStart
!else if "${AG_PHASE}" == "Finalize"
  StrCpy $AGStage 3
  StrCpy $AGCaption "$AGUI_AGFinalizing"
  Call AGPhaseStart
!else if "${AG_PHASE}" == "Register"
  !insertmacro AGCheckpoint 1 0
!else if "${AG_PHASE}" == "Release"
  !insertmacro AGCheckpoint 2 0
!else if "${AG_PHASE}" == "Complete"
  !insertmacro AGCheckpoint 3 0
!else
  !error "Unknown installer display phase"
!endif
ClearErrors
Goto agDisplayDone${AG_PHASE}
agDisplayPreserve${AG_PHASE}:
SetErrors
agDisplayDone${AG_PHASE}:
!undef AG_PHASE
