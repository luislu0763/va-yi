@echo off
title Va译 - Build Windows EXE
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js LTS from https://nodejs.org
  pause
  exit /b 1
)
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
set CSC_IDENTITY_AUTO_DISCOVERY=false
if not exist "node_modules\electron-builder" (
  echo [1/2] Installing dependencies via npmmirror ...
  call npm install --registry=https://registry.npmmirror.com --no-audit --no-fund
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)
if not exist "node_modules\electron\dist\electron.exe" (
  call node "node_modules\electron\install.js"
)
echo [2/2] Packaging Windows portable EXE ...
call npx electron-builder --win portable --x64
if errorlevel 1 (
  echo [ERROR] Packaging failed. See logs above.
  pause
  exit /b 1
)
echo [DONE] Portable EXE created inside dist folder!
explorer "%~dp0dist"
pause
