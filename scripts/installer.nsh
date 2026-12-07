; NSIS custom uninstall script for Momentum
; Cleans up leftover data on uninstall

!macro customUnInstall
  ; 仅清理更新缓存，不删用户数据（~/.momentum）
  RMDir /r "$LOCALAPPDATA\momentum-updater"
!macroend

