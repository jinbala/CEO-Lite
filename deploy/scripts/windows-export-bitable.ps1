param(
  [Parameter(Mandatory = $true)]
  [ValidateScript({ Test-Path -LiteralPath $_ -PathType Leaf })]
  [string] $InputFile,
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[^\s;|&<>]+$')]
  [string] $SshTarget,
  [string] $RemoteDirectory = '/home/jin/ceo-lite/data/exports/bitable'
)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $InputFile).Path
$extension = [IO.Path]::GetExtension($source).ToLowerInvariant()
if ($extension -notin @('.csv', '.xlsx', '.xls', '.json')) { throw 'Export must be CSV, XLSX, XLS or JSON.' }
if ($RemoteDirectory -notmatch '^/[A-Za-z0-9_./-]+$' -or $RemoteDirectory.Contains('..')) {
  throw 'RemoteDirectory must be a safe absolute POSIX path without parent traversal.'
}
$scp = Get-Command scp -ErrorAction SilentlyContinue
$ssh = Get-Command ssh -ErrorAction SilentlyContinue
if (-not $scp -or -not $ssh) { throw 'OpenSSH scp and ssh are required; configure key-based access and host alias first.' }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$remoteName = "bitable-$stamp$extension"
& $ssh.Source $SshTarget "mkdir -p '$RemoteDirectory'"
if ($LASTEXITCODE -ne 0) { throw 'Could not create the server export directory.' }
& $scp.Source -- $source "${SshTarget}:$RemoteDirectory/$remoteName"
if ($LASTEXITCODE -ne 0) { throw 'Upload of the manual Feishu Bitable export failed.' }

# Keep the newest four exports across formats; the source file is never changed.
$prune = 'cd "{0}" && find . -maxdepth 1 -type f -name "bitable-*" -printf "%f\n" | sort -r | tail -n +5 | while IFS= read -r f; do [ -z "$f" ] || rm -- "$f"; done' -f $RemoteDirectory
& $ssh.Source $SshTarget $prune
if ($LASTEXITCODE -ne 0) { throw 'Export uploaded, but remote retention cleanup failed; review the export directory.' }
Write-Output "Uploaded $remoteName to ${SshTarget}:$RemoteDirectory; retained up to four exports."
