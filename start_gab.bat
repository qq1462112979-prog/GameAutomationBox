@echo off
cd /d "%~dp0"
set "PY_CMD="
if exist ".venv\Scripts\pythonw.exe" set "PY_CMD=.venv\Scripts\pythonw.exe"
if defined PY_CMD goto launch
if exist ".venv\Scripts\python.exe" set "PY_CMD=.venv\Scripts\python.exe"
if defined PY_CMD goto launch
pythonw -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=pythonw"
if defined PY_CMD goto launch
pyw -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=pyw"
if defined PY_CMD goto launch
python -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=python"
if defined PY_CMD goto launch
py -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=py"
if not defined PY_CMD goto no_python
:launch
start "" "%PY_CMD%" "%~dp0run_gab.py" --silent %*
exit /b 0
:no_python
echo [GAB] Python interpreter not found. Please install Python 3 first.
pause
exit /b 1
