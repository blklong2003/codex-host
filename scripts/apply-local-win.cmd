@echo off
setlocal
cd /d "%~dp0.."
where pwsh >nul 2>&1
if %errorlevel%==0 (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0sync-local-win.ps1" -ApplyOnly
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0sync-local-win.ps1" -ApplyOnly
)
if errorlevel 1 (
  echo.
  echo Update failed. Check ^<InstallDir^>\.sync-local-win.log for details.
  pause
)
