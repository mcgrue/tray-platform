# Run only this copy step elevated. The payload is never executed as admin.
#Requires -RunAsAdministrator
param([Parameter(Mandatory)][string]$Stage, [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$Digest)
$ErrorActionPreference = 'Stop'
$base = [Environment]::GetFolderPath('CommonApplicationData')
$vendor = Join-Path $base 'OpenAI'
$root = Join-Path $vendor 'Codex'
$assets = Join-Path $root 'tray-platform'
$policy = Join-Path $root 'hooks.json'
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetSecurityDescriptorSddlForm('O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)')
foreach ($folder in @($vendor, $root, $assets)) {
    if (-not [IO.Directory]::Exists($folder)) { [void][IO.Directory]::CreateDirectory($folder, $acl) }
    if (([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint)) { throw "Unsafe directory $folder" }
    $existing = Get-Acl -LiteralPath $folder
    $owners = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    if ($existing.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $owners) { throw "Check owner of $folder" }
    foreach ($rule in $existing.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $owners -and
            ([int64]$rule.FileSystemRights -band 0x500d0156)) { throw "Check write access to $folder" }
    }
}
$work = Join-Path $root ('install-' + [Guid]::NewGuid())
[void][IO.Directory]::CreateDirectory($work, $acl)
$files = @('node.exe','profile.json','attention-hook.cjs','attention-images.cjs','attention-answers.cjs','attention-completion-dismissal.cjs','managed-hook.cjs','previous','hooks.json')
foreach ($name in @('SHA256SUMS') + $files) {
    $from = Join-Path $Stage $name
    if ([IO.File]::GetAttributes($from) -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid input' }
    [IO.File]::Copy($from, (Join-Path $work $name))
}
$manifest = Join-Path $work 'SHA256SUMS'
if ((Get-FileHash -LiteralPath $manifest).Hash -ne $Digest) { throw 'Manifest changed' }
$lines = Get-Content -LiteralPath $manifest
foreach ($name in $files) {
    $checksum = (Get-FileHash -LiteralPath (Join-Path $work $name)).Hash
    if ("$checksum  $name" -notin $lines) { throw "Staged file changed: $name" }
}
$signature = Get-AuthenticodeSignature -FilePath (Join-Path $work 'node.exe')
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=OpenJS Foundation(,|$)') { throw 'Expected a signed Node.js runtime' }
$previous = Get-Content -Raw -LiteralPath (Join-Path $work 'previous')
$current = if (Test-Path -LiteralPath $policy) { (Get-FileHash -LiteralPath $policy).Hash } else { 'absent' }
if ($previous -ne $current) { throw 'System hooks changed while installing' }
foreach ($name in $files) {
    if ($name -eq 'previous') { continue }
    $source = Join-Path $work $name
    $target = if ($name -eq 'hooks.json') { $policy } else { Join-Path $assets $name }
    if (Test-Path -LiteralPath $target) {
        if ([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) { throw 'Check destination' }
        if ((Get-FileHash -LiteralPath $target).Hash -eq (Get-FileHash -LiteralPath $source).Hash) { continue }
        [IO.File]::Replace($source, $target, (Join-Path $work "backup-$name"))
    } else { [IO.File]::Move($source, $target) }
    $fileAcl = New-Object System.Security.AccessControl.FileSecurity
    $fileAcl.SetSecurityDescriptorSddlForm('O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)')
    [IO.File]::SetAccessControl($target, $fileAcl)
}
