@echo off
setlocal
title Enduring-Tenacity-Forge
if not exist "%~dp0scripts\Setup-EnduringTenacity.ps1" (
  echo The setup files are missing. Keep this file inside the Enduring-Tenacity-Forge folder.
  pause
  exit /b 1
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Setup-EnduringTenacity.ps1" -Port 5173
set "code=%errorlevel%"
if not "%code%"=="0" (
  echo.
  echo Setup did not finish. The message above explains why. Press any key to close.
  pause >nul
)
exit /b %code%
