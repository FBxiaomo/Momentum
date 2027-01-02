# 在当前 PowerShell 会话中点加载；只设置当前进程与子进程，不改系统环境。
$ProjectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$MobileWork = Join-Path $ProjectRoot 'temp\mobile'
$env:TMP = Join-Path $MobileWork 'tmp'
$env:TEMP = $env:TMP
$env:TMPDIR = $env:TMP
$env:GRADLE_USER_HOME = Join-Path $MobileWork 'cache\gradle'
$env:ANDROID_USER_HOME = Join-Path $MobileWork 'cache\android'
$env:ANDROID_EMULATOR_HOME = $env:ANDROID_USER_HOME
$env:ANDROID_AVD_HOME = Join-Path $MobileWork 'cache\android\avd'
$env:PUB_CACHE = Join-Path $MobileWork 'cache\pub'
$env:NPM_CONFIG_CACHE = Join-Path $MobileWork 'cache\npm'
$env:NODE_COMPILE_CACHE = Join-Path $MobileWork 'cache\node'
$env:PIP_CACHE_DIR = Join-Path $MobileWork 'cache\pip'
$env:XDG_CACHE_HOME = Join-Path $MobileWork 'cache'
$env:XDG_CONFIG_HOME = Join-Path $MobileWork 'config'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:FLUTTER_SUPPRESS_ANALYTICS = 'true'
$env:DART_SUPPRESS_ANALYTICS = 'true'
[System.IO.Directory]::CreateDirectory($env:TMP) | Out-Null
[System.IO.Directory]::CreateDirectory($env:XDG_CACHE_HOME) | Out-Null
[System.IO.Directory]::CreateDirectory($env:ANDROID_USER_HOME) | Out-Null
[System.IO.Directory]::CreateDirectory($env:XDG_CONFIG_HOME) | Out-Null
