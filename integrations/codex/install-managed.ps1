# Run from a normal Windows PowerShell session. Elevate only the protected copy.
param(
    [switch]$Ubuntu,
    [string]$UbuntuNode = '/usr/bin/node'
)
$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot 'install-managed.cjs'
if ($Ubuntu) {
    if (-not $UbuntuNode.StartsWith('/')) { throw 'Specify the absolute Ubuntu Node path' }
    $wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
    $folder = & $wsl -d Ubuntu --exec wslpath -a $PSScriptRoot
    if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve the Ubuntu installer path' }
    $prepared = & $wsl -d Ubuntu --exec $UbuntuNode "$folder/install-managed.cjs" prepare
    if ($LASTEXITCODE -ne 0) { throw 'Ubuntu staging failed' }
    $payload = $prepared | ConvertFrom-Json
    & $wsl -d Ubuntu -u root --exec /bin/sh "$folder/install-managed-linux.sh" $payload.directory $payload.hash
    if ($LASTEXITCODE -ne 0) { throw 'Ubuntu machine installation failed' }
    & $wsl -d Ubuntu --exec $UbuntuNode "$folder/install-managed.cjs" finish
    if ($LASTEXITCODE -ne 0) { throw 'Ubuntu verification failed' }
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
    $directory = Join-Path $codexHome 'tray-platform'
    [void][IO.Directory]::CreateDirectory($directory)
    $marker = Join-Path $directory 'monitor-ubuntu'
    if (-not (Test-Path -LiteralPath $marker)) { [IO.File]::WriteAllText($marker, "Ubuntu") }
} else {
    $node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    $prepared = & $node $installer prepare
    if ($LASTEXITCODE -ne 0) { throw 'Windows staging failed' }
    $payload = $prepared | ConvertFrom-Json
    $copy = Join-Path $PSScriptRoot 'install-managed-windows.ps1'
    $arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Stage "{1}" -Digest {2}' -f $copy, $payload.directory, $payload.hash
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $result = Start-Process -FilePath $powershell -Verb RunAs -WindowStyle Hidden -ArgumentList $arguments -Wait -PassThru
    if ($result.ExitCode -ne 0) { throw 'Could not install protected files. Check ownership, ACLs and Node signature.' }
    & $node $installer finish
    if ($LASTEXITCODE -ne 0) { throw 'Windows verification failed' }
}
