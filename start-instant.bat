@echo off
title Va译 - Instant Local Server
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js LTS from https://nodejs.org
  pause
  exit /b 1
)
echo Starting Va译 local backend on http://127.0.0.1:3456 ...
echo Keep this window minimized while using Va译.
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 600; if (Get-Command msedge -ErrorAction SilentlyContinue) { Start-Process msedge -ArgumentList '--app=http://127.0.0.1:3456','--window-size=980,640' } else { Start-Process 'http://127.0.0.1:3456' }"
set HOST=127.0.0.1
set PORT=3456
node src\server\preview-server.js
pause
