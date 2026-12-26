[CmdletBinding()]
param(
    # The release output folder: src-tauri\target\<triple>\release
    [Parameter(Mandatory = $true)][string]$Root,

    # The self-signed CinaVault code-signing certificate (SHA-1 thumbprint).
    [string]$Thumbprint = 'C0A6F0830FFB53D82421196C5C09DAE8DAC3E948'
)

# Verifies the self-signed signing path. Every app executable and installer
# must carry an Authenticode signature issued by the CinaVault self-signed
# certificate, with a timestamp. A self-signed root is not publicly trusted,
# so signtool /pa does not apply; identity is pinned to the thumbprint.
#
# Run 51934153559 showed the app executable reading "not signed" at this
# step even though the build log recorded two successful signings of that
# exact path. To make any recurrence self-diagnosing, every checked file's
# raw signature status is printed, and a file that first reads NotSigned is
# re-checked once after a short pause (a transient reader/AV lock must not
# fail the release; the file still has to verify signed on the recheck).

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$bundle = Join-Path $Root 'bundle'
$installers = @(Get-ChildItem -LiteralPath $bundle -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension -in '.msi', '.exe' })
$apps = @(Get-ChildItem -LiteralPath $Root -File -Filter '*.exe' -ErrorAction SilentlyContinue)

if ($installers.Count -eq 0) { throw "No installers found under $bundle." }
if ($apps.Count -eq 0) { throw "No app executable found in $Root." }

$failures = @()
foreach ($file in @($apps + $installers)) {
    $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($sig.Status -eq 'NotSigned') {
        Start-Sleep -Seconds 5
        $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
    }
    Write-Host "Check: $($file.Name) status=$($sig.Status)"
    if ($sig.Status -eq 'NotSigned' -or -not $sig.SignerCertificate) {
        $failures += "$($file.Name): not signed"
    } elseif ($sig.SignerCertificate.Thumbprint -ne $Thumbprint) {
        $failures += "$($file.Name): signed by $($sig.SignerCertificate.Thumbprint), expected $Thumbprint"
    } elseif (-not $sig.TimeStamperCertificate) {
        $failures += "$($file.Name): signature has no timestamp"
    } else {
        Write-Host "Signed: $($file.Name) by $($sig.SignerCertificate.Subject) (self-signed, timestamped)"
    }
}

if ($failures.Count -gt 0) {
    throw "Signature verification failed:`n$($failures -join "`n")"
}
