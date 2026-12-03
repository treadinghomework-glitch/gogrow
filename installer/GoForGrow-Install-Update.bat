@echo off
setlocal EnableExtensions EnableDelayedExpansion

:: ============================================================================
:: GoForGrow — Windows Installer & Auto-Updater
:: Repository : https://github.com/treadinghomework-glitch/GoForGrow.git
:: Install Dir: D:\task goforgrow
:: ============================================================================

title GoForGrow Installer ^& Updater

set "REPO_URL=https://github.com/treadinghomework-glitch/GoForGrow.git"
set "BRANCH=main"
set "INSTALL_DIR=D:\task goforgrow"

echo.
echo ============================================================
echo   GoForGrow — Software Installer ^& Update System
echo ============================================================
echo   Repository : %REPO_URL%
echo   Target Dir : %INSTALL_DIR%
echo ============================================================
echo.

:: 1. Verify Git is installed
where git >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Git is not installed on this PC.
    echo Please install Git from: https://git-scm.com/download/win
    echo Then run this installer again.
    echo.
    pause
    exit /b 1
)

:: 2. Verify Node.js and npm are installed
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is not installed on this PC.
    echo Please install Node.js LTS from: https://nodejs.org/
    echo Then run this installer again.
    echo.
    pause
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    echo [ERROR] npm was not found in PATH.
    echo Please reinstall Node.js LTS from: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

:: 3. Ensure target drive / folder exists
if not exist "%INSTALL_DIR%" (
    echo [1/5] Creating folder "%INSTALL_DIR%"...
    mkdir "%INSTALL_DIR%"
    if errorlevel 1 (
        echo [ERROR] Could not create "%INSTALL_DIR%". Please verify drive D: is available.
        pause
        exit /b 1
    )
)

:: 4. Fresh Install OR In-Place Update (safe even if this .bat is already inside D:\task goforgrow; preserves data\ and .env)
pushd "%INSTALL_DIR%"
if exist ".git" (
    echo [2/5] Existing GoForGrow installation found. Checking GitHub for updates...
    git remote set-url origin "%REPO_URL%" >nul 2>&1
    git fetch origin "%BRANCH%"
    if errorlevel 1 (
        echo [ERROR] Failed to connect to GitHub. Check your internet connection and verify the repository is public.
        popd
        pause
        exit /b 1
    )
    git checkout "%BRANCH%" >nul 2>&1
    git pull --ff-only origin "%BRANCH%"
    if errorlevel 1 (
        echo [INFO] Syncing tracked software files to latest GitHub release while keeping your local data\ folder...
        git reset --hard "origin/%BRANCH%"
    )
) else (
    echo [2/5] Installing GoForGrow from GitHub into "%INSTALL_DIR%"...
    git init -b "%BRANCH%" >nul 2>&1
    if errorlevel 1 (
        git init >nul 2>&1
    )
    git remote remove origin >nul 2>&1
    git remote add origin "%REPO_URL%"
    git fetch origin "%BRANCH%"
    if errorlevel 1 (
        echo [ERROR] Failed to fetch %REPO_URL%.
        echo Make sure the GoForGrow software has been published publicly to GitHub on branch "%BRANCH%".
        popd
        pause
        exit /b 1
    )
    git checkout -f -B "%BRANCH%" "origin/%BRANCH%"
    if errorlevel 1 (
        echo [ERROR] Failed to unpack GoForGrow files into "%INSTALL_DIR%".
        popd
        pause
        exit /b 1
    )
    git branch --set-upstream-to="origin/%BRANCH%" "%BRANCH%" >nul 2>&1
)

:: 5. Install dependencies & build production bundle
if not exist ".env" (
    if exist ".env.example" (
        copy /Y ".env.example" ".env" >nul
    )
)

echo [3/5] Installing / updating software dependencies...
call npm install
if errorlevel 1 (
    echo [ERROR] npm install failed.
    popd
    pause
    exit /b 1
)

echo [4/5] Building GoForGrow production app...
call npm run build
if errorlevel 1 (
    echo [ERROR] Build failed.
    popd
    pause
    exit /b 1
)

:: 6. Create Start-GoForGrow.bat launcher, Update-GoForGrow.bat & Desktop shortcuts
echo [5/5] Creating launcher, updater, and Desktop shortcuts...
(
    echo @echo off
    echo title GoForGrow Server
    echo cd /d "%INSTALL_DIR%"
    echo echo Starting GoForGrow on http://localhost:3000 ...
    echo start "" http://localhost:3000
    echo call npm run start
    echo pause
) > "%INSTALL_DIR%\Start-GoForGrow.bat"

if exist "%INSTALL_DIR%\installer\GoForGrow-Install-Update.bat" (
    copy /Y "%INSTALL_DIR%\installer\GoForGrow-Install-Update.bat" "%INSTALL_DIR%\Update-GoForGrow.bat" >nul
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$ws = New-Object -ComObject WScript.Shell; " ^
    "$desk = [Environment]::GetFolderPath('Desktop'); " ^
    "$s1 = $ws.CreateShortcut((Join-Path $desk 'GoForGrow.lnk')); " ^
    "$s1.TargetPath = '%INSTALL_DIR%\Start-GoForGrow.bat'; " ^
    "$s1.WorkingDirectory = '%INSTALL_DIR%'; " ^
    "$s1.Description = 'Launch GoForGrow'; " ^
    "$s1.Save(); " ^
    "$s2 = $ws.CreateShortcut((Join-Path $desk 'Update GoForGrow.lnk')); " ^
    "$s2.TargetPath = '%INSTALL_DIR%\Update-GoForGrow.bat'; " ^
    "$s2.WorkingDirectory = '%INSTALL_DIR%'; " ^
    "$s2.Description = 'Update GoForGrow from GitHub'; " ^
    "$s2.Save();" >nul 2>&1

popd

echo.
echo ============================================================
echo   GoForGrow Installed / Updated Successfully!
echo ============================================================
echo   Folder : %INSTALL_DIR%
echo   Launch : Double-click "GoForGrow" on Desktop
echo            (or %INSTALL_DIR%\Start-GoForGrow.bat)
echo   Update : Double-click "Update GoForGrow" on Desktop
echo            (or %INSTALL_DIR%\Update-GoForGrow.bat)
echo ============================================================
echo.

choice /C YN /M "Start GoForGrow right now"
if errorlevel 2 goto :done
if errorlevel 1 (
    start "" "%INSTALL_DIR%\Start-GoForGrow.bat"
)

:done
endlocal
exit /b 0
