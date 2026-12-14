@echo off
setlocal
title LocaForge (native desktop)
cd /d "%~dp0"

REM ============================================================
REM  LocaForge NATIVE desktop window (Tauri).
REM  Checks Node, Rust and the Tauri CLI itself.
REM  Needs Visual Studio C++ build tools + Windows SDK installed.
REM ============================================================

REM --- 1. Node ---
where node >nul 2>nul
if not %errorlevel%==0 (
  echo Node.js is required. Opening download page...
  start "" https://nodejs.org/en/download
  pause & exit /b 1
)

REM --- 2. Rust / cargo ---
where cargo >nul 2>nul
if not %errorlevel%==0 (
  echo Rust is not installed.
  where winget >nul 2>nul
  if %errorlevel%==0 (
    echo Installing Rust via winget...
    winget install -e --id Rustlang.Rustup --accept-source-agreements --accept-package-agreements
  ) else (
    start "" https://rustup.rs
  )
  echo After Rust finishes installing, CLOSE this window and run RunDesktop.bat again.
  pause & exit /b 0
)

REM --- 3. Tauri CLI ---
cargo tauri --version >nul 2>nul
if not %errorlevel%==0 (
  echo Installing the Tauri CLI ^(one-time, may take a few minutes^)...
  cargo install tauri-cli --version "^^2.0"
)

REM --- 4. Run ---
echo Building and launching the native window... first build can take a few minutes.
cd gui\src-tauri
cargo tauri dev
endlocal
pause
