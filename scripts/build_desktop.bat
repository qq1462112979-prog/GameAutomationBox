@echo off
cd /d "%~dp0.."
set "PY_CMD=python"
where python >nul 2>nul
if errorlevel 1 set "PY_CMD=py"
"%PY_CMD%" "%~dp0build_desktop.py" %*
pause

