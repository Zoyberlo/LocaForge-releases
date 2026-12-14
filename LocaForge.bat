@echo off
setlocal
cd /d "%~dp0"

REM ============================================================
REM  LocaForge launcher.
REM  Prefers the NATIVE window (Tauri/WebView2). If the small Rust
REM  exe isn't built yet, it is built ONCE (cargo --release; no
REM  runtime downloads, no zip) and then reused on every launch.
REM  Falls back to an Edge/Chrome app-window if Rust isn't installed.
REM ============================================================

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\launcher.ps1"
