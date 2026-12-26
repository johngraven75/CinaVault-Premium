[CmdletBinding()]
param(
    # Where to write the Tauri config overlay that turns signing on.
    [string]$ConfigPath = (Join-Path ([IO.Path]::GetTempPath()) 'cinavault-signing.tauri.json'),

    # Absolute path of sign-windows-pfx.ps1; defaults to the copy next to this script.
    [string]$SignScript = (Join-Path $PSScriptRoot 'sign-windows-pfx.ps1'),

    # The self-signed CinaVault code-signing certificate (SHA-1 thumbprint).
    [string]$Thumbprint = 'C0A6F0830FFB53D82421196C5C09DAE8DAC3E948'
)

# Self-signed fallback for Windows code signing (docs/CODE_SIGNING.md).
# When the WINDOWS_CERTIFICATE (base64 PFX) and WINDOWS_CERTIFICATE_PASSWORD
# secrets are present, and Azure Artifact Signing has not already configured
# signing, this imports the PFX into the runner's CurrentUser\My store and
# writes a Tauri overlay whose bundle.windows.signCommand runs
# sign-windows-pfx.ps1 on each file Tauri signs (app executable, NSIS
# installer and uninstaller, MSI). The signCommand route mirrors the Azure
# path; Tauri's native certificateThumbprint route signed the installers
# but left the app executable unsigned (release run 51854054682).
# Otherwise the build stays unsigned. Azure, when configured, wins: this
# script changes nothing when CINAVAULT_SIGNING_CONFIG is already set.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-ActionEnv([string]$Name, [string]$Value) {
    if ($env:GITHUB_ENV) { Add-Content -LiteralPath $env:GITHUB_ENV -Value "$Name=$Value" -Encoding utf8 }
}

function Write-ActionOutput([string]$Name, [string]$Value) {
    if ($env:GITHUB_OUTPUT) { Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "$Name=$Value" -Encoding utf8 }
}

if (-not [string]::IsNullOrWhiteSpace($env:CINAVAULT_SIGNING_CONFIG)) {
    Write-Host 'Signing already configured (Azure Artifact Signing); self-signed PFX path skipped.'
    Write-ActionOutput 'enabled' 'false'
    return
}

if ([string]::IsNullOrWhiteSpace($env:WINDOWS_CERTIFICATE) -or [string]::IsNullOrWhiteSpace($env:WINDOWS_CERTIFICATE_PASSWORD)) {
    Write-Host '::warning title=Self-signed signing not configured::WINDOWS_CERTIFICATE and WINDOWS_CERTIFICATE_PASSWORD secrets are not set.'
    Write-ActionOutput 'enabled' 'false'
    return
}

$pfxPath = Join-Path ([IO.Path]::GetTempPath()) 'cinavault-windows.pfx'
[IO.File]::WriteAllBytes($pfxPath, [Convert]::FromBase64String($env:WINDOWS_CERTIFICATE))
try {
    $secure = ConvertTo-SecureString $env:WINDOWS_CERTIFICATE_PASSWORD -AsPlainText -Force
    $imported = Import-PfxCertificate -FilePath $pfxPath -CertStoreLocation 'Cert:\CurrentUser\My' -Password $secure
} finally {
    Remove-Item -LiteralPath $pfxPath -Force -ErrorAction SilentlyContinue
}

if ($imported.Thumbprint -ne $Thumbprint) {
    throw "Imported certificate thumbprint $($imported.Thumbprint) does not match the expected $Thumbprint."
}

$signScript = (Resolve-Path -LiteralPath $SignScript).Path

$overlay = @{
    bundle = @{
        windows = @{
            signCommand = @{
                cmd  = 'pwsh'
                args = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $signScript, '%1')
            }
        }
    }
}

$overlay | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $ConfigPath -Encoding utf8

Write-ActionEnv 'CINAVAULT_SIGNING_CONFIG' $ConfigPath
Write-ActionOutput 'enabled' 'true'

if (Test-Path 'test-evidence/TEST-NOTES.md') {
    '- Code signing identity: self-signed certificate (CN=Johnathan LeCorn), thumbprint C0A6F0830FFB53D82421196C5C09DAE8DAC3E948 — signed and timestamped, root not publicly trusted.' | Add-Content test-evidence/TEST-NOTES.md
}

Write-Host "Code signing enabled with the self-signed CinaVault certificate $Thumbprint."
