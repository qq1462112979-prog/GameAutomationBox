@echo off
cd /d "%~dp0"
set "PY_CMD="
if exist ".venv\Scripts\python.exe" set "PY_CMD=.venv\Scripts\python.exe"
if defined PY_CMD goto run_setup
py -3 -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=py -3"
if defined PY_CMD goto run_setup
python -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=python"
if defined PY_CMD goto run_setup
echo [GAB] Python 3.10+ not found. Please install Python 3 first.
pause
exit /b 1
:run_setup
%PY_CMD% "%~dp0scripts\setup_source_env.py" %*
if errorlevel 1 (
    echo.
    echo [GAB] Setup failed. Please check the error output above.
    pause
    exit /b 1
)
echo.
echo [GAB] Setup finished. You can now launch GAB via GameAutomationBox.exe or start_gab.bat.
pause
exit /b 0
