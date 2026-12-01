@echo off
title Va译 - Electron Launcher
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js LTS from https://nodejs.org
  pause
  exit /b 1
)
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
if not exist "node_modules\electron\install.js" (
  echo [1/2] Installing npm packages via npmmirror ...
  call npm install --registry=https://registry.npmmirror.com --no-audit --no-fund
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo [2/2] Downloading Electron runtime via npmmirror ...
  call node "node_modules\electron\install.js"
  if errorlevel 1 (
    echo [ERROR] Electron runtime download failed. You can run start-instant.bat instead!
    pause
    exit /b 1
  )
)
echo Launching Va译 ...
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
exit /b 0
