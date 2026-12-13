@echo off
REM One-time setup on Windows: makes .venv and installs everything Notch needs.
cd /d "%~dp0"
py -3 -m venv .venv || goto :error
.venv\Scripts\python -m pip install --upgrade pip
.venv\Scripts\python -m pip install -r requirements.txt && goto :installed
REM The optional noise filter (pyrnnoise) may have no Windows build for this Python: install the rest without it.
echo.
echo Retrying without the optional noise filter (Notch works the same without it)...
findstr /v /i /b "pyrnnoise" requirements.txt > "%TEMP%\notch-requirements.txt"
.venv\Scripts\python -m pip install -r "%TEMP%\notch-requirements.txt" || goto :error
:installed
if not exist .env (
  copy .env.example .env >nul
  echo Made .env from .env.example - put your API keys in it.
)
echo.
echo Done. Start Notch with:  start_windows.bat
pause
exit /b 0
:error
echo Setup failed - see the message above.
pause
exit /b 1
