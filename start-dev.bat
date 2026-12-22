@echo off
REM ============================================================================
REM  GoForGrow - Quick Start Development Server
REM  This batch file starts the development server immediately
REM ============================================================================

cd /d "%~dp0"

REM Check if node_modules exists
if not exist "node_modules" (
    echo Installing dependencies...
    call npm.cmd install
    if errorlevel 1 exit /b 1
)

echo.
echo ╔════════════════════════════════════════════════════════════════╗
echo ║          GoForGrow - Development Server                        ║
echo ║          Starting on http://localhost:3000                     ║
echo ╚════════════════════════════════════════════════════════════════╝
echo.
echo Press Ctrl+C to stop the server
echo.

call npm.cmd run dev
pause
