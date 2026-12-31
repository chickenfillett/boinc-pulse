; BOINC Pulse NSIS installer hooks
; The bundled official BOINC core client lives under $INSTDIR\resources\backend\.
; Existing BOINC data (projects, accounts, credits, tasks) is never deleted or
; overwritten: the Rust backend detects the active BOINC data directory and
; reuses any already-running BOINC daemon.

!macro NSIS_HOOK_PREINSTALL
  DetailPrint "BOINC Pulse: preserving existing BOINC data directory"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Ensure a usable default data directory on machines without a prior BOINC install.
  ; NSIS has no $PROGRAMDATA constant: under SetShellVarContext all, $APPDATA
  ; resolves to the machine-wide ProgramData folder.
  SetShellVarContext all
  CreateDirectory "$APPDATA\BOINC"
  ; Grant built-in Users group write access (SID is language-independent).
  ExecWait 'icacls "$APPDATA\BOINC" /grant "*S-1-5-32-545:(OI)(CI)M"' $0
  SetShellVarContext current
  DetailPrint "BOINC Pulse: BOINC core client installed to $INSTDIR\resources\backend"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Do not stop BOINC: tasks may be running and data must stay intact.
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Explicitly keep BOINC data directory and all project state.
!macroend
