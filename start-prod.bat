@echo off
REM ============================================================================
REM  GoForGrow - Quick Start Production Server
REM  This batch file starts the production server immediately
REM ============================================================================

cd /d "%~dp0"

REM Check if node_modules exists
if not exist "node_modules" (
    echo Installing dependencies...
    call npm.cmd install
    if errorlevel 1 exit /b 1
)

if not exist "dist\index.html" (
    echo Building frontend...
    call npm.cmd run build
    if errorlevel 1 exit /b 1
)

echo.
echo ╔════════════════════════════════════════════════════════════════╗
echo ║          GoForGrow - Production Server                         ║
echo ║          Starting on http://localhost:3000                     ║
echo ╚════════════════════════════════════════════════════════════════╝
echo.
echo Press Ctrl+C to stop the server
echo.

call npm.cmd start
pause
