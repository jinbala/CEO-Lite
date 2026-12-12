param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[A-Za-z0-9_-]+$')]
  [string] $RemoteName,
  [string] $RemotePath = 'ceo-lite/backups',
  [string] $Destination = (Join-Path $PSScriptRoot '..\..\backups'),
  [int] $Keep = 14
)

$ErrorActionPreference = 'Stop'
if ($Keep -lt 1) { throw 'Keep must be at least 1.' }
$rclone = Get-Command rclone -ErrorAction SilentlyContinue
if (-not $rclone) { throw 'Install rclone and configure the named remote on this Windows account first.' }
$remote = "${RemoteName}:${RemotePath}"
$names = @(& $rclone.Source lsf $remote --files-only | Where-Object { $_ -match '^backup-\d{8}-\d{6}\.tar\.gz$' } | Sort-Object -Descending)
if ($LASTEXITCODE -ne 0) { throw "Could not list remote backups: $remote" }
if ($names.Count -eq 0) { throw "No matching backup archive found at $remote" }

$null = New-Item -ItemType Directory -Force -Path $Destination
$download = Join-Path $Destination $names[0]
& $rclone.Source copyto "$remote/$($names[0])" $download
if ($LASTEXITCODE -ne 0) { throw "Download failed: $($names[0])" }

$tar = Get-Command tar -ErrorAction SilentlyContinue
if (-not $tar) { throw 'Windows tar.exe is required to verify the downloaded archive.' }
& $tar.Source -tzf $download *> $null
if ($LASTEXITCODE -ne 0) { Remove-Item -LiteralPath $download -Force; throw 'Downloaded archive failed tar verification and was removed.' }

Get-ChildItem -LiteralPath $Destination -File -Filter 'backup-*.tar.gz' |
  Sort-Object Name -Descending | Select-Object -Skip $Keep |
  Remove-Item -Force
Write-Output "Downloaded and verified $download; retained up to $Keep local archives."
