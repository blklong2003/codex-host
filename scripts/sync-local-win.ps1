<#
.SYNOPSIS
  Build, atomically hot-swap (including detached self-restart), or roll back
  the personal fork `app/` + `shell/` JS layer into a Windows CodexHost
  installation without reinstalling or compiling Rust.

.EXAMPLE
  # Safe while CodexHost is running: build & stage into build/local-win-stage
  .\scripts\sync-local-win.ps1 -BuildOnly

.EXAMPLE
  # Detached self-restart from inside CodexHost (uses already staged build):
  .\scripts\sync-local-win.ps1 -ApplyOnly -Detached

.EXAMPLE
  # Full build (while running) + detached handoff restart:
  .\scripts\sync-local-win.ps1 -Detached

.EXAMPLE
  # Sync upstream/main, rebase personal commits, build, and detached restart:
  .\scripts\sync-local-win.ps1 -SyncUpstream -Detached

.EXAMPLE
  # Restore the most recent backup (supports -Detached or external terminal):
  .\scripts\sync-local-win.ps1 -Rollback
#>
[CmdletBinding()]
param(
  [string]$InstallDir = "",
  [string]$StageDir = "",
  [switch]$SyncUpstream,
  [switch]$BuildOnly,
  [switch]$ApplyOnly,
  [switch]$SkipPrereqs,
  [switch]$Detached,
  [int]$DelaySeconds = 0,
  [switch]$Rollback,
  [string]$BackupName = "",
  [int]$KeepBackups = 5,
  [switch]$NoLaunch,
  [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($StageDir)) {
  $StageDir = Join-Path $RepoRoot "build\local-win-stage"
}

function Resolve-CodexHostInstallDir([string]$ExplicitDir) {
  if (-not [string]::IsNullOrWhiteSpace($ExplicitDir)) {
    return $ExplicitDir.TrimEnd('\', '/')
  }
  if (-not [string]::IsNullOrWhiteSpace($env:CODEXHOST_INSTALL_DIR)) {
    return $env:CODEXHOST_INSTALL_DIR.TrimEnd('\', '/')
  }
  if (-not [string]::IsNullOrWhiteSpace($env:CODEXHOST_CLI_PATH) -and (Test-Path $env:CODEXHOST_CLI_PATH)) {
    $binDir = Split-Path $env:CODEXHOST_CLI_PATH -Parent
    if ((Split-Path $binDir -Leaf) -ieq "bin") {
      return (Split-Path $binDir -Parent).TrimEnd('\', '/')
    }
  }
  $cmd = Get-Command codexhost.exe -ErrorAction SilentlyContinue
  if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace($cmd.Source)) {
    $binDir = Split-Path $cmd.Source -Parent
    if ((Split-Path $binDir -Leaf) -ieq "bin") {
      return (Split-Path $binDir -Parent).TrimEnd('\', '/')
    }
  }
  $regPaths = @(
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
  )
  $entry = Get-ItemProperty $regPaths -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like "*codexhost*" -and -not [string]::IsNullOrWhiteSpace($_.InstallLocation) } |
    Select-Object -First 1
  if ($null -ne $entry) {
    return $entry.InstallLocation.TrimEnd('\', '/')
  }
  return (Join-Path $env:LOCALAPPDATA "Programs\codexhost")
}

$InstallDir = Resolve-CodexHostInstallDir $InstallDir

$LauncherExe = Join-Path $InstallDir "bin\codexhost.exe"
$PortableNodeDir = Join-Path $InstallDir "runtime"
$PortableNodeExe = Join-Path $PortableNodeDir "node.exe"
$InstalledAppDir = Join-Path $InstallDir "app"
$InstalledShellParent = Join-Path $InstallDir "libexec\codexhost-shell\resources\app"
$InstalledShellDir = Join-Path $InstalledShellParent "shell"
$LogPath = Join-Path $InstallDir ".sync-local-win.log"

function Write-SyncLog([string]$Message, [string]$Color = "Gray") {
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
  Write-Host $line -ForegroundColor $Color
  try {
    if (Test-Path $InstallDir) {
      Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
    }
  } catch {
    # Logging must never abort an apply or rollback.
  }
}

function Quote-Arg([string]$Value) {
  '"' + ($Value -replace '"', '\"') + '"'
}

function Start-DetachedHandoff([string[]]$ForwardArgs) {
  $pwshExe = (Get-Command pwsh.exe -ErrorAction SilentlyContinue)?.Source
  if ([string]::IsNullOrWhiteSpace($pwshExe)) {
    $pwshExe = (Get-Command powershell.exe -ErrorAction Stop).Source
  }
  $scriptPath = $PSCommandPath
  $allArgs = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-WindowStyle", "Hidden",
    "-File", $scriptPath
  ) + $ForwardArgs
  $commandLine = (Quote-Arg $pwshExe) + " " + (($allArgs | ForEach-Object { Quote-Arg $_ }) -join " ")
  # Win32_Process.Create spawns via WmiPrvSE.exe outside the CodexHost process tree
  # and Job Object, while staying in the caller's interactive desktop Session.
  $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $commandLine
  }
  if ($res.ReturnValue -ne 0) {
    throw "Failed to launch detached handoff process (Win32_Process.Create ReturnValue=$($res.ReturnValue))"
  }
  Write-SyncLog "Launched detached handoff PID=$($res.ProcessId); log: $LogPath" "Green"
  return $res.ProcessId
}

function Assert-ExternalTerminal {
  if (-not $Force -and (-not [string]::IsNullOrWhiteSpace($env:CODEXHOST_THREAD_ID))) {
    throw @"
Refusing to stop/replace CodexHost synchronously from inside an active CodexHost session.
Use -Detached for safe automatic handoff restart:
  .\scripts\sync-local-win.ps1 -ApplyOnly -Detached
Or run in an external Windows PowerShell window:
  .\scripts\sync-local-win.ps1 -ApplyOnly
"@
  }
}

function Stop-InstalledCodexHost {
  if (Test-Path $LauncherExe) {
    Write-SyncLog "Stopping running CodexHost services via $LauncherExe stop..." "Cyan"
    try {
      & $LauncherExe stop | Out-Null
    } catch {
      Write-SyncLog "codexhost stop returned warning: $($_.Exception.Message)" "Yellow"
    }
    Start-Sleep -Seconds 2
  }
}

function Start-InstalledCodexHost {
  if ($NoLaunch) {
    Write-SyncLog "-NoLaunch specified; skipping restart." "Yellow"
    return
  }
  if (Test-Path $LauncherExe) {
    Write-SyncLog "Launching CodexHost: $LauncherExe" "Cyan"
    Start-Process -FilePath $LauncherExe -WorkingDirectory $InstallDir | Out-Null
  }
}

function Move-DirectoryWithRetry([string]$Source, [string]$Destination, [int]$MaxAttempts = 20) {
  for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
    try {
      Move-Item -LiteralPath $Source -Destination $Destination -Force
      return
    } catch {
      if ($attempt -eq $MaxAttempts) {
        throw "Failed to move '$Source' -> '$Destination' after $MaxAttempts attempts: $($_.Exception.Message)"
      }
      Start-Sleep -Milliseconds 1000
    }
  }
}

function Prune-OldBackups {
  if ($KeepBackups -lt 1) { return }
  $backups = @(Get-ChildItem -LiteralPath $InstallDir -Directory -Filter ".backup-*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
  if ($backups.Count -le $KeepBackups) { return }
  foreach ($stale in ($backups | Select-Object -Skip $KeepBackups)) {
    try {
      Remove-Item -LiteralPath $stale.FullName -Recurse -Force
      Write-SyncLog "Pruned old backup: $($stale.Name)" "DarkGray"
    } catch {
      Write-SyncLog "Could not prune old backup $($stale.Name): $($_.Exception.Message)" "Yellow"
    }
  }
}

if ($BuildOnly -and ($ApplyOnly -or $Rollback -or $Detached)) {
  throw "-BuildOnly cannot be combined with -ApplyOnly, -Rollback, or -Detached."
}

# Handle Rollback (optionally via -Detached)
if ($Rollback) {
  $backups = @(Get-ChildItem -LiteralPath $InstallDir -Directory -Filter ".backup-*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
  if ($backups.Count -eq 0) {
    throw "No .backup-* directories found under $InstallDir"
  }
  $chosen = if ([string]::IsNullOrWhiteSpace($BackupName)) {
    $backups[0]
  } else {
    $backups | Where-Object { $_.Name -eq $BackupName } | Select-Object -First 1
  }
  if ($null -eq $chosen) {
    throw "Backup '$BackupName' not found under $InstallDir"
  }
  if ($Detached) {
    $delay = if ($DelaySeconds -gt 0) { $DelaySeconds } else { 3 }
    $forward = @(
      "-Rollback",
      "-InstallDir", $InstallDir,
      "-BackupName", $chosen.Name,
      "-DelaySeconds", "$delay",
      "-Force"
    )
    if ($NoLaunch) { $forward += "-NoLaunch" }
    Start-DetachedHandoff $forward | Out-Null
    exit 0
  }

  Assert-ExternalTerminal
  if ($DelaySeconds -gt 0) {
    Write-SyncLog "Waiting ${DelaySeconds}s before rollback handoff..." "Cyan"
    Start-Sleep -Seconds $DelaySeconds
  }
  $backupApp = Join-Path $chosen.FullName "app"
  $backupShell = Join-Path $chosen.FullName "shell"
  if (-not (Test-Path $backupApp)) {
    throw "Backup is missing app/: $backupApp"
  }

  # Pre-copy restore candidates BEFORE stopping CodexHost for minimal downtime.
  $restoreAppNew = Join-Path $InstallDir "app.restore-new"
  $restoreShellNew = Join-Path $InstalledShellParent "shell.restore-new"
  if (Test-Path $restoreAppNew) { Remove-Item -LiteralPath $restoreAppNew -Recurse -Force }
  Copy-Item -LiteralPath $backupApp -Destination $restoreAppNew -Recurse -Force
  $hasBackupShell = (Test-Path $backupShell) -and (Test-Path $InstalledShellParent)
  if ($hasBackupShell) {
    if (Test-Path $restoreShellNew) { Remove-Item -LiteralPath $restoreShellNew -Recurse -Force }
    Copy-Item -LiteralPath $backupShell -Destination $restoreShellNew -Recurse -Force
  }

  Stop-InstalledCodexHost
  $trashDir = Join-Path $InstallDir ".rollback-prev-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
  New-Item -ItemType Directory -Force -Path $trashDir | Out-Null
  try {
    if (Test-Path $InstalledAppDir) {
      Move-DirectoryWithRetry $InstalledAppDir (Join-Path $trashDir "app")
    }
    Move-DirectoryWithRetry $restoreAppNew $InstalledAppDir
    if ($hasBackupShell) {
      if (Test-Path $InstalledShellDir) {
        Move-DirectoryWithRetry $InstalledShellDir (Join-Path $trashDir "shell")
      }
      Move-DirectoryWithRetry $restoreShellNew $InstalledShellDir
    }
    Remove-Item -LiteralPath $trashDir -Recurse -Force -ErrorAction SilentlyContinue
  } catch {
    Write-SyncLog "Rollback error; attempting to restore previous directories: $($_.Exception.Message)" "Red"
    if ((-not (Test-Path $InstalledAppDir)) -and (Test-Path (Join-Path $trashDir "app"))) {
      Move-Item -LiteralPath (Join-Path $trashDir "app") -Destination $InstalledAppDir -Force
    }
    if ($hasBackupShell -and (-not (Test-Path $InstalledShellDir)) -and (Test-Path (Join-Path $trashDir "shell"))) {
      Move-Item -LiteralPath (Join-Path $trashDir "shell") -Destination $InstalledShellDir -Force
    }
    throw
  }

  Start-InstalledCodexHost
  Write-SyncLog "Rollback complete from $($chosen.Name)." "Green"
  exit 0
}

# Build & stage phase (always safe while CodexHost is running)
if (-not $ApplyOnly) {
  if ($SyncUpstream) {
    Write-SyncLog "Fetching upstream and rebasing current branch onto upstream/main..." "Cyan"
    & git -C $RepoRoot fetch upstream
    if ($LASTEXITCODE -ne 0) { throw "git fetch upstream failed" }
    & git -C $RepoRoot rebase upstream/main
    if ($LASTEXITCODE -ne 0) { throw "git rebase upstream/main failed; resolve conflicts and retry" }
  }

  $nodeExe = if (Test-Path $PortableNodeExe) { $PortableNodeExe } else { "node" }
  if (Test-Path $PortableNodeDir) {
    $env:PATH = "$PortableNodeDir;$env:PATH"
  }
  if ([string]::IsNullOrWhiteSpace($env:npm_execpath)) {
    $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($null -ne $npmCmd) {
      $npmCli = Join-Path (Split-Path $npmCmd.Source -Parent) "node_modules\npm\bin\npm-cli.js"
      if (Test-Path $npmCli) {
        $env:npm_execpath = $npmCli
      }
    }
  }
  Write-SyncLog "Using Node: $nodeExe ($(& $nodeExe -v))" "Cyan"

  $stageArgs = @(
    (Join-Path $RepoRoot "scripts\stage-local-win-app.mjs"),
    "--output", $StageDir
  )
  if ($SkipPrereqs) {
    $stageArgs += "--skip-prereqs"
  }
  & $nodeExe @stageArgs
  if ($LASTEXITCODE -ne 0) {
    throw "stage-local-win-app.mjs failed with exit code $LASTEXITCODE"
  }

  if ($BuildOnly) {
    Write-SyncLog "Build & stage complete at $StageDir." "Green"
    Write-SyncLog "Next: run .\scripts\sync-local-win.ps1 -ApplyOnly -Detached (or double-click scripts\apply-local-win.cmd)." "Yellow"
    exit 0
  }
}

$stagedApp = Join-Path $StageDir "app"
$stagedShell = Join-Path $StageDir "shell"
$manifestPath = Join-Path $StageDir "stage-manifest.json"
if (-not (Test-Path $manifestPath) -or -not (Test-Path $stagedApp)) {
  throw "Staged payload not found at $StageDir. Run with -BuildOnly first."
}
if (-not (Test-Path $InstalledAppDir)) {
  throw "Installed CodexHost app/ directory not found at $InstalledAppDir"
}

# Hand off apply phase to a truly detached WMI process outside CodexHost's process tree
if ($Detached) {
  $delay = if ($DelaySeconds -gt 0) { $DelaySeconds } else { 3 }
  $forward = @(
    "-ApplyOnly",
    "-InstallDir", $InstallDir,
    "-StageDir", $StageDir,
    "-DelaySeconds", "$delay",
    "-KeepBackups", "$KeepBackups",
    "-Force"
  )
  if ($NoLaunch) { $forward += "-NoLaunch" }
  Start-DetachedHandoff $forward | Out-Null
  exit 0
}

Assert-ExternalTerminal

if ($DelaySeconds -gt 0) {
  Write-SyncLog "Waiting ${DelaySeconds}s before apply handoff..." "Cyan"
  Start-Sleep -Seconds $DelaySeconds
}

# Pre-copy staged payload onto the target volume BEFORE stopping CodexHost so
# the actual swap window is just two atomic Move-Item calls (<1s).
$appNew = Join-Path $InstallDir "app.new"
$shellNew = Join-Path $InstalledShellParent "shell.new"
$applyShell = (Test-Path $stagedShell) -and (Test-Path $InstalledShellParent)

Write-SyncLog "Pre-staging app.new from $stagedApp..." "Cyan"
if (Test-Path $appNew) { Remove-Item -LiteralPath $appNew -Recurse -Force }
Copy-Item -LiteralPath $stagedApp -Destination $appNew -Recurse -Force
if ($applyShell) {
  Write-SyncLog "Pre-staging shell.new from $stagedShell..." "Cyan"
  if (Test-Path $shellNew) { Remove-Item -LiteralPath $shellNew -Recurse -Force }
  Copy-Item -LiteralPath $stagedShell -Destination $shellNew -Recurse -Force
}

Stop-InstalledCodexHost

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupDir = Join-Path $InstallDir ".backup-$timestamp"
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$backupApp = Join-Path $backupDir "app"
$backupShell = Join-Path $backupDir "shell"

try {
  Write-SyncLog "Atomically swapping app/ (backup -> $backupDir)..." "Cyan"
  Move-DirectoryWithRetry $InstalledAppDir $backupApp
  Move-DirectoryWithRetry $appNew $InstalledAppDir
  if ($applyShell) {
    Write-SyncLog "Atomically swapping shell/..." "Cyan"
    if (Test-Path $InstalledShellDir) {
      Move-DirectoryWithRetry $InstalledShellDir $backupShell
    }
    Move-DirectoryWithRetry $shellNew $InstalledShellDir
  }
} catch {
  Write-SyncLog "Swap failed; auto-rolling back from ${backupDir}: $($_.Exception.Message)" "Red"
  if ((-not (Test-Path $InstalledAppDir)) -and (Test-Path $backupApp)) {
    Move-Item -LiteralPath $backupApp -Destination $InstalledAppDir -Force
  }
  if ($applyShell -and (-not (Test-Path $InstalledShellDir)) -and (Test-Path $backupShell)) {
    Move-Item -LiteralPath $backupShell -Destination $InstalledShellDir -Force
  }
  throw
}

Prune-OldBackups
Start-InstalledCodexHost
Write-SyncLog "Hot-swap complete! Backup saved at $backupDir." "Green"
