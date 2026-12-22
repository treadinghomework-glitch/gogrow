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
    set "LOCAL_CHANGES="
    for /f "delims=" %%i in ('git status --porcelain --untracked-files=no') do set "LOCAL_CHANGES=1"
    if defined LOCAL_CHANGES (
        echo [ERROR] Tracked local changes were found in "%INSTALL_DIR%".
        echo Commit or back up those changes before updating. No files were changed.
        popd
        pause
        exit /b 1
    )
    git remote set-url origin "%REPO_URL%" >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] Could not configure the GoForGrow Git remote.
        popd
        pause
        exit /b 1
    )
    git fetch origin "%BRANCH%"
    if errorlevel 1 (
        echo [ERROR] Failed to connect to GitHub. Check your internet connection and verify the repository is public.
        popd
        pause
        exit /b 1
    )
    git checkout "%BRANCH%" >nul 2>&1
    if errorlevel 1 (
        git checkout --track -b "%BRANCH%" "origin/%BRANCH%"
        if errorlevel 1 (
            echo [ERROR] Could not switch to branch "%BRANCH%".
            popd
            pause
            exit /b 1
        )
    )
    git pull --ff-only origin "%BRANCH%"
    if errorlevel 1 (
        echo [ERROR] Update was not a fast-forward. Local files were not reset or deleted.
        echo Back up your work and resolve the local branch state before trying again.
        popd
        pause
        exit /b 1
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
    git checkout -B "%BRANCH%" "origin/%BRANCH%"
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
    echo setlocal
    echo title GoForGrow Server
    echo if /i "%%~1"=="--server" goto run_server
    echo start "GoForGrow Server" "%%~f0" --server
    echo powershell -NoProfile -ExecutionPolicy Bypass -Command "$deadline = (Get-Date).AddSeconds(60); while ((Get-Date) -lt $deadline) { try { $response = Invoke-WebRequest -Uri 'http://127.0.0.1:3000' -UseBasicParsing -TimeoutSec 2; if ($response.StatusCode -lt 500) { exit 0 } } catch {}; Start-Sleep -Seconds 1 }; exit 1"
    echo if errorlevel 1 goto startup_failed
    echo start "" "http://localhost:3000"
    echo exit /b 0
    echo :startup_failed
    echo echo [ERROR] GoForGrow did not respond at http://localhost:3000. Check the server window.
    echo pause
    echo exit /b 1
    echo :run_server
    echo cd /d "%INSTALL_DIR%"
    echo if errorlevel 1 exit /b 1
    echo echo Starting GoForGrow server...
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
