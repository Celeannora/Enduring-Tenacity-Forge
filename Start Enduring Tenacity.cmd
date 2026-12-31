@echo off
setlocal
set "setup=%~dp0scripts\Setup-EnduringTenacity.ps1"
if not exist "%setup%" (
  echo Setup files are missing. Keep this launcher in the project folder.
  exit /b 1
)
start "Enduring Tenacity Forge" "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%setup%" -Port 5173
exit /b 0
