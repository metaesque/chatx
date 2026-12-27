@echo off
setlocal
set "GEMX_DIR=%~dp0"
set "SERVER_PY=%GEMX_DIR%bin\chatx_server.py"

where pyw >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" /B pyw -3 "%SERVER_PY%" --serve
  exit /b 0
)

where pythonw >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" /B pythonw "%SERVER_PY%" --serve
  exit /b 0
)

where py >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" /B py -3 "%SERVER_PY%" --serve
  exit /b 0
)

where python >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" /B python "%SERVER_PY%" --serve
  exit /b 0
)

echo Python 3 was not found on PATH. Please install Python 3.10+ from python.org.
pause
exit /b 1
