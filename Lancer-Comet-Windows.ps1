# Windows PowerShell : clic droit > Exécuter avec PowerShell.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    Write-Host 'Node.js 22 ou plus récent est nécessaire : https://nodejs.org/' -ForegroundColor Yellow
    Read-Host 'Appuyez sur Entrée pour fermer'
    exit 1
}
& $nodeCommand.Source (Join-Path $PSScriptRoot 'tools/launch.cjs')
$exitCode = $LASTEXITCODE
if ($null -eq $exitCode) { $exitCode = 1 }
if ($exitCode -ne 0) { Read-Host 'Appuyez sur Entrée pour fermer' | Out-Null }
exit $exitCode
