$ErrorActionPreference = 'Stop'
$store = Join-Path $PSScriptRoot '../.data/signing'
$public = Join-Path $PSScriptRoot '../src/main/update-keys.json'
if ((Test-Path -LiteralPath $public) -or (Test-Path -LiteralPath $store)) {
    throw 'Ya hay claves. No se sobrescriben claves de actualizaciones.'
}
New-Item -ItemType Directory -Path $store | Out-Null
$keys = @{}
foreach ($kind in 'desktop', 'service') {
    $pair = node -e "const k = require('node:crypto').generateKeyPairSync('ed25519'); process.stdout.write(JSON.stringify({pub:k.publicKey.export({type:'spki',format:'pem'}), priv:k.privateKey.export({type:'pkcs8',format:'der'}).toString('base64')}))" | ConvertFrom-Json
    if (-not $pair.priv) { throw 'Error al crear las claves.' }
    $keys[$kind] = $pair.pub
    $encrypted = ConvertTo-SecureString -String $pair.priv -AsPlainText -Force | ConvertFrom-SecureString
    Set-Content -LiteralPath (Join-Path $store "$kind.dpapi") -Value $encrypted -Encoding ascii
}
[IO.File]::WriteAllText($public, ($keys | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
Write-Output 'Claves públicas guardadas. Las claves privadas se cifraron con DPAPI para el usuario actual.'
