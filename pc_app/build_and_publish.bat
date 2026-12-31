@echo off
cd /d "%~dp0"
where py >nul 2>&1
if %ERRORLEVEL%==0 (
  py -3 build_and_publish.py
) else (
  python build_and_publish.py
)
echo.
pause
