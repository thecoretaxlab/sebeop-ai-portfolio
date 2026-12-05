# Runs only as the owner's Windows account. Downloads encrypted files over the existing SSH connection.
param([string]$BackupHome = "$env:USERPROFILE\Documents\Codex\sebeop-operations")
$ErrorActionPreference = 'Stop'
$server = 'root@203.0.113.10'
$sshKey = "$env:USERPROFILE\.ssh\sebeop_server"
# Every connection has a connect limit and a keepalive. After sleep or a dropped network a dead TCP session must fail
# this run instead of hanging until the scheduler kills it (2026-10-15~17: no status written for two days).
$sshOpts = @('-i', $sshKey, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3')
$vault = Join-Path $BackupHome 'archives'
New-Item -ItemType Directory -Path $vault -Force | Out-Null
$statusPath = Join-Path $BackupHome 'pull-status.json'
function Write-Status([hashtable]$fields) {
  ($fields + @{ at = [datetime]::UtcNow.ToString('o') }) | ConvertTo-Json | Set-Content -LiteralPath $statusPath -Encoding UTF8
}
$lockPath = Join-Path $BackupHome 'pull.lock'
$lock = $null
$startedAt = $null
try {
  $lock = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
  # Written before any network call: a run the scheduler terminates stays visible as 'running' with its start time
  # instead of leaving the previous 'ok'.
  $startedAt = [datetime]::UtcNow.ToString('o')
  Write-Status @{ status = 'running'; startedAt = $startedAt }
  # A download interrupted earlier is never trusted; it is fetched and verified again.
  foreach ($file in Get-ChildItem -LiteralPath $vault -File) {
    if ($file.Name -match '^sebeop-\d{8}T\d{6}Z-(daily|full)\.sbk\.partial$') { Remove-Item -LiteralPath $file.FullName }
  }
  # No nested double quotes: Windows PowerShell 5.1 and PowerShell 7 escape native arguments differently.
  # One connection lists every archive with its size.
  $remoteFiles = @(& ssh @sshOpts $server 'find /srv/sebeop-backups -maxdepth 1 -type f -printf ''%s %p\n''')
  if ($LASTEXITCODE -ne 0) { throw 'Cannot list server backups' }
  $sizes = @{}
  foreach ($line in $remoteFiles) { if ($line -match '^(\d+) (/srv/sebeop-backups/[^/]+)$') { $sizes[$Matches[2]] = [int64]$Matches[1] } }
  # A checksum is published only after encryption completes; ignore an archive still being written.
  $names = @($sizes.Keys | Where-Object { $_ -match '^/srv/sebeop-backups/sebeop-\d{8}T\d{6}Z-(daily|full)\.sbk$' -and $sizes.ContainsKey($_ + '.sha256') } | ForEach-Object { ($_ -split '/')[-1] } | Sort-Object)
  if ($names.Count -eq 0) { throw 'Server has no backup yet' }
  # One more connection for every checksum instead of one ssh per archive.
  $digestLines = @(& ssh @sshOpts $server 'grep -H '''' /srv/sebeop-backups/*.sha256')
  if ($LASTEXITCODE -ne 0) { throw 'Cannot read backup checksums' }
  $digests = @{}
  foreach ($line in $digestLines) { if ($line -match '^/srv/sebeop-backups/([^/:]+)\.sha256:([a-f0-9]{64})\s*$') { $digests[$Matches[1]] = $Matches[2] } }
  $copied = 0
  foreach ($name in $names) {
    if ($name -notmatch '^sebeop-\d{8}T\d{6}Z-(daily|full)\.sbk$') { throw 'Unexpected backup filename' }
    $target = Join-Path $vault $name
    $sidecar = "$target.sha256"
    $digest = $digests[$name]
    if (-not $digest) { throw 'Cannot read backup checksum' }
    $size = $sizes["/srv/sebeop-backups/$name"]
    # The local sidecar is written only after a verified download or a verified re-hash. When it matches the server
    # digest and the size matches, the archive is not re-read every hour (one full archive is 2.4GB).
    $verified = $false
    if ((Test-Path -LiteralPath $target) -and (Test-Path -LiteralPath $sidecar)) {
      $verified = ((Get-Item -LiteralPath $target).Length -eq $size) -and ([System.IO.File]::ReadAllText($sidecar).Trim() -eq $digest)
    }
    if (-not $verified -and (Test-Path -LiteralPath $target)) {
      $verified = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -eq $digest
    }
    if (-not $verified) {
      & scp -q @sshOpts "${server}:/srv/sebeop-backups/$name" "$target.partial"
      if ($LASTEXITCODE -ne 0) { throw 'Backup download failed' }
      if ((Get-FileHash -LiteralPath "$target.partial" -Algorithm SHA256).Hash.ToLowerInvariant() -ne $digest) { throw 'Backup checksum mismatch' }
      Move-Item -LiteralPath "$target.partial" -Destination $target -Force
      $copied++
    }
    [System.IO.File]::WriteAllText($sidecar, $digest + "`n", [System.Text.UTF8Encoding]::new($false))
  }
  # Only prune our specifically named archive files, under the resolved vault, after a successful download.
  $vaultFull = [System.IO.Path]::GetFullPath($vault) + [System.IO.Path]::DirectorySeparatorChar
  foreach ($file in Get-ChildItem -LiteralPath $vault -File) {
    if ($file.Name -match '^sebeop-(\d{8})T\d{6}Z-(daily|full)\.sbk(?:\.sha256)?$') {
      $days = if ($Matches[2] -eq 'daily') { 35 } else { 28 }
      $created = [datetime]::ParseExact($Matches[1], 'yyyyMMdd', [cultureinfo]::InvariantCulture)
      if ($created -lt [datetime]::UtcNow.Date.AddDays(-$days) -and $file.FullName.StartsWith($vaultFull, [StringComparison]::OrdinalIgnoreCase)) { Remove-Item -LiteralPath $file.FullName }
    }
  }
  # The stats directory may not exist on a fresh server; created here it must stay readable by the service account.
  & ssh @sshOpts $server 'test -d /srv/sebeop-data/stats || install -d -o sebeop -g sebeop -m 0750 /srv/sebeop-data/stats; date -u +%Y-%m-%dT%H:%M:%SZ > /srv/sebeop-data/stats/backup-offsite.txt; chown sebeop:sebeop /srv/sebeop-data/stats/backup-offsite.txt; chmod 600 /srv/sebeop-data/stats/backup-offsite.txt'
  if ($LASTEXITCODE -ne 0) { throw 'Offsite confirmation failed' }
  Write-Status @{ status = 'ok'; startedAt = $startedAt; checked = $names.Count; downloaded = $copied }
} catch {
  Write-Status @{ status = 'failed'; startedAt = $startedAt; message = $_.Exception.Message }
  throw
} finally { if ($lock) { $lock.Dispose() } }
