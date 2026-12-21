@echo off
cd /d "%~dp0.."
set "PY_CMD=python"
where python >nul 2>nul
if not errorlevel 1 goto run_build
set "PY_CMD=py"
where py >nul 2>nul
if not errorlevel 1 goto run_build
echo [GAB] Python 3.10+ not found. Please install Python 3.10 or newer first.
set "EXIT_CODE=1"
goto finish
:run_build
"%PY_CMD%" "%~dp0build_desktop.py" %*
set "EXIT_CODE=%ERRORLEVEL%"
:finish
pause
exit /b %EXIT_CODE%

