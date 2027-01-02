$ErrorActionPreference = 'Stop'
$vault = Join-Path $env:USERPROFILE '.momentum-android-signing'
$pin = 'AC62ACF8B28FA9E9A4BB0A0D62E87D49889B0FCEFC57BE08AC1BB3FC1A608B56'
$required = @('momentum.p12','momentum.cer','fingerprint.txt','password.dpapi','last-version-code.txt')
foreach ($name in $required) {
  if (-not (Test-Path -LiteralPath (Join-Path $vault $name) -PathType Leaf)) {
    throw "Missing signing file: $name. Use the original Windows signing environment; do not generate a new key."
  }
}
$cert = $null
$key = $null
$secure = $null
try {
  $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new((Join-Path $vault 'momentum.cer'))
  $publicHash = $cert.GetCertHashString([System.Security.Cryptography.HashAlgorithmName]::SHA256)
  if ($publicHash -ne $pin -or (Get-Content -LiteralPath (Join-Path $vault 'fingerprint.txt') -Raw).Trim() -ne $pin) {
    throw 'Certificate mismatch'
  }
  $secure = Get-Content -LiteralPath (Join-Path $vault 'password.dpapi') | ConvertTo-SecureString
  $key = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new((Join-Path $vault 'momentum.p12'),$secure,[System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet)
  if (-not $key.HasPrivateKey -or $key.GetCertHashString([System.Security.Cryptography.HashAlgorithmName]::SHA256) -ne $pin) {
    throw 'Private key unavailable or certificate mismatch'
  }
  Write-Output "Signing identity verified: $publicHash"
  Write-Output "Last signed versionCode: $((Get-Content -LiteralPath (Join-Path $vault 'last-version-code.txt') -Raw).Trim())"
} catch {
  throw 'Signing identity verification failed. Use the original Windows user and existing vault. Do not regenerate the key.'
} finally {
  if ($null -ne $key) { $key.Dispose() }
  if ($null -ne $cert) { $cert.Dispose() }
  if ($null -ne $secure) { $secure.Dispose() }
}
$tools = Join-Path $env:LOCALAPPDATA 'Momentum/AndroidTools'
foreach($file in @('sdk/android-16/aapt.exe','sdk/android-16/lib/apksigner.jar','sdk/android-16/zipalign.exe')) {
  Write-Output "$file : $(Test-Path -LiteralPath (Join-Path $tools $file) -PathType Leaf)"
}
Write-Output 'Read-only check complete. This check does not sign or publish any APK.'
