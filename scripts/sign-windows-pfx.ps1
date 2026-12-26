[CmdletBinding()]
param(
    # File Tauri asks us to sign: the app executable, the NSIS installer and
    # uninstaller, or the MSI. Tauri substitutes it for %1 in signCommand.
    [Parameter(Mandatory = $true, Position = 0)][string]$Path,

    # The self-signed CinaVault code-signing certificate (SHA-1 thumbprint),
    # imported into Cert:\CurrentUser\My by configure-windows-signing-pfx.ps1.
    [string]$Thumbprint = 'C0A6F0830FFB53D82421196C5C09DAE8DAC3E948'
)

# Signs one file with the self-signed CinaVault certificate using the
# Windows SDK signtool (SHA-256 digest, DigiCert RFC 3161 timestamp).
# Called by `tauri build` through bundle.windows.signCommand, which the
# release workflow only sets after configure-windows-signing-pfx.ps1 has
# imported the PFX and written the overlay. The signCommand route is used
# instead of Tauri's certificateThumbprint support because the built-in
# path signed the installers but left the app executable unsigned
# (release run 51854054682, verify step: "cinavault-premium.exe: not
# signed"). See docs/CODE_SIGNING.md.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "File to sign was not found: $Path"
}

$cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$Thumbprint" -ErrorAction SilentlyContinue
if (-not $cert) {
    throw "Self-signed signing certificate $Thumbprint is not in Cert:\CurrentUser\My; run configure-windows-signing-pfx.ps1 first."
}

$sdkRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$signTool = Get-ChildItem -LiteralPath $sdkRoot -Recurse -File -Filter 'signtool.exe' -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
    Sort-Object FullName -Descending |
    Select-Object -First 1 -ExpandProperty FullName
if ([string]::IsNullOrWhiteSpace($signTool)) { throw 'Windows SDK SignTool was not found.' }

& $signTool sign /sha1 $Thumbprint /fd SHA256 /tr 'http://timestamp.digicert.com' /td SHA256 /v $Path
if ($LASTEXITCODE -ne 0) {
    throw "Signing failed for $Path (exit code $LASTEXITCODE)."
}

Write-Host "Signed $Path"
