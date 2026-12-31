; electron-builder 26.15: customHeader runs AFTER the assisted directory page
; is compiled, BEFORE installUtil.nsh and installSection.nsh. Old clients and
; double-clicks launch without --updated. Let both shortcut checks use the
; normal KeepShortcuts + existing target EXE guards even for those upgrades.
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    !ifdef allowToChangeInstallationDirectory
      !undef allowToChangeInstallationDirectory
    !endif
  !endif
!macroend

!macro customUnInstall
  ; 仅清理更新缓存，不删用户数据（~/.momentum）
  RMDir /r "$LOCALAPPDATA\momentum-updater"
!macroend

