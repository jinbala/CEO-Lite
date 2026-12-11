param(
  [string] $TaskName = 'CEO-Lite 店小秘自动导出',
  [string] $ProjectRoot = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
  [string] $ScriptPath = '',
  [string] $NodePath = '',
  [string] $DailyAt = '06:00',
  [string] $RunAsUser = ''
)

$ErrorActionPreference = 'Stop'

if ($DailyAt -notmatch '^([01]\d|2[0-3]):[0-5]\d$') {
  throw 'DailyAt must use 24-hour HH:mm, for example 06:00.'
}
if (-not (Test-Path -LiteralPath $ProjectRoot -PathType Container)) {
  throw "ProjectRoot does not exist: $ProjectRoot"
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path

if ([string]::IsNullOrWhiteSpace($ScriptPath)) {
  $ScriptPath = Join-Path $ProjectRoot 'export-script\index.mjs'
}
if (-not (Test-Path -LiteralPath $ScriptPath -PathType Leaf)) {
  throw "Export entry script does not exist: $ScriptPath"
}
$ScriptPath = (Resolve-Path -LiteralPath $ScriptPath).Path

if ([string]::IsNullOrWhiteSpace($NodePath)) {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js was not found on PATH; pass -NodePath explicitly.' }
  $NodePath = $node.Source
}
if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
  throw "Node.js executable does not exist: $NodePath"
}
$NodePath = (Resolve-Path -LiteralPath $NodePath).Path

$user = if ([string]::IsNullOrWhiteSpace($RunAsUser)) {
  [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
} else {
  $RunAsUser
}

$action = New-ScheduledTaskAction `
  -Execute $NodePath `
  -Argument "`"$ScriptPath`" --boot" `
  -WorkingDirectory $ProjectRoot

$triggers = @(
  (New-ScheduledTaskTrigger -AtLogOn -User $user),
  (New-ScheduledTaskTrigger -Daily -At $DailyAt)
)

$principal = New-ScheduledTaskPrincipal `
  -UserId $user `
  -LogonType Interactive `
  -RunLevel Limited

$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 2)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $triggers `
  -Settings $settings `
  -Principal $principal `
  -Description '每天 06:00 及登录时补跑店小秘自动导出（北京时间）。' `
  -Force | Out-Null

$registered = Get-ScheduledTask -TaskName $TaskName
[pscustomobject]@{
  TaskName = $registered.TaskName
  State = [string] $registered.State
  NodePath = $NodePath
  ScriptPath = $ScriptPath
  WorkingDirectory = $ProjectRoot
  DailyAt = $DailyAt
  RunAsUser = $user
  Triggers = @($registered.Triggers | ForEach-Object { $_.CimClass.CimClassName })
} | ConvertTo-Json -Depth 3
