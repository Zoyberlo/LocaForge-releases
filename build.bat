@echo off
REM ============================================================
REM  Build the portable LocaForge distribution (LocaForge.exe + zip).
REM  Just double-click this file. No need to type any commands.
REM ============================================================
cd /d "%~dp0"
echo Building LocaForge portable app (downloads Node + Python the first time)...
echo This can take a few minutes. Please wait.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build.ps1"
echo.
echo ============================================================
echo  Done. Give this file to the other person:
echo     %~dp0dist\LocaForge-portable.zip
echo  They unzip it anywhere and run LocaForge.exe (nothing to install).
echo ============================================================
echo.
pause
