# Ejecutar únicamente al preparar la publicación con gh autenticado.
$ErrorActionPreference = 'Stop'
foreach ($kind in 'desktop', 'service') {
    $repo = if ($kind -eq 'desktop') { 'DeibydBarragan/ignite-music-desktop' } else { 'DeibydBarragan/ignite-music' }
    $key = Get-Content -LiteralPath (Join-Path $PSScriptRoot "../.data/signing/$kind.dpapi") | ConvertTo-SecureString
    [System.Net.NetworkCredential]::new('', $key).Password | gh secret set IGNITE_SIGNING_KEY --repo $repo
    if ($LASTEXITCODE -ne 0) { throw "No se pudo configurar la firma en $repo" }
}
