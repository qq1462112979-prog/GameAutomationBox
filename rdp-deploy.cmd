@echo off
setlocal EnableExtensions

set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

set "REPO_DIR=%~dp0"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"

echo ============================================================
echo  Repo Deployer - One-Click Deploy
echo  Project: GameAutomationBox
echo  Repo: %REPO_DIR%
echo ============================================================

where rdp >nul 2>&1
if not errorlevel 1 (
    rdp deploy "%REPO_DIR%" %*
    goto :after_deploy
)
if exist "%USERPROFILE%\.local\bin\rdp.exe" (
    "%USERPROFILE%\.local\bin\rdp.exe" deploy "%REPO_DIR%" %*
    goto :after_deploy
)
where py >nul 2>&1
if not errorlevel 1 (
    py -3 -m repo_deployer deploy "%REPO_DIR%" %*
    goto :after_deploy
)
where python >nul 2>&1
if not errorlevel 1 (
    python -m repo_deployer deploy "%REPO_DIR%" %*
    goto :after_deploy
)
echo [ERROR] Repo Deployer (rdp) was not found.
echo Install repo-deployer via: uv tool install repo-deployer or pip install repo-deployer
echo Or add the rdp executable or Python to PATH and try again.
set "EXIT_CODE=1"
goto :done

:after_deploy
set "EXIT_CODE=%ERRORLEVEL%"

if "%EXIT_CODE%"=="0" (
    echo [OK] Deploy completed.
) else (
    echo [ERROR] Deploy failed, exit code: %EXIT_CODE%.
)

:done
if not defined RDP_NO_PAUSE pause
exit /b %EXIT_CODE%
