@echo off
cd /d "%~dp0"
set "PY_CMD="
if exist ".venv\Scripts\python.exe" goto check_venv
goto find_py
:check_venv
".venv\Scripts\python.exe" -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 set "PY_CMD=.venv\Scripts\python.exe"
if defined PY_CMD goto run_setup
:find_py
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 set "PY_CMD=py -3"
if defined PY_CMD goto run_setup
python -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 set "PY_CMD=python"
if defined PY_CMD goto run_setup
echo [GAB] Python 3.10+ not found. Please install Python 3.10 or newer first.
set "EXIT_CODE=1"
goto finish
:run_setup
%PY_CMD% "%~dp0scripts\setup_source_env.py" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto setup_failed
echo.
echo [GAB] Setup finished. You can now launch GAB via GameAutomationBox.exe or start_gab.bat.
goto finish
:setup_failed
echo.
echo [GAB] Setup failed. Please check the error output above.
:finish
pause
exit /b %EXIT_CODE%
