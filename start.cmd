@echo off
setlocal
cd /d "%~dp0"
set "PY=.venv-local\Scripts\python.exe"
if exist "%PY%" (
    "%PY%" -c "import sys" >nul 2>&1
    if not errorlevel 1 goto check
)
if exist ".venv\Scripts\python.exe" (
    .venv\Scripts\python.exe -c "import fastapi, uvicorn, httpx, win32crypt, PIL, faster_whisper" >nul 2>&1
    if not errorlevel 1 (
        set "PY=.venv\Scripts\python.exe"
        goto frontend
    )
)
echo Creating a local Python environment for this PC...
python -m venv .venv-local
if errorlevel 1 goto fail
:check
"%PY%" -c "import fastapi, uvicorn, httpx, win32crypt, PIL, faster_whisper" >nul 2>&1
if not errorlevel 1 goto frontend
"%PY%" -m pip install -r requirements.txt
if errorlevel 1 goto fail
:frontend
if exist frontend\dist\index.html goto serve
if not exist frontend\node_modules\.bin\vite.cmd call npm.cmd --prefix frontend ci
if errorlevel 1 goto fail
call npm.cmd --prefix frontend run build
if errorlevel 1 goto fail
:serve
echo http://127.0.0.1:8765
"%PY%" -m uvicorn server:app --host 127.0.0.1 --port 8765
if not errorlevel 1 exit /b 0
:fail
pause
exit /b 1
