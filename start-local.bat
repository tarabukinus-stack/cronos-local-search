@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0CronosLocalSearch.exe" (
    "%~dp0CronosLocalSearch.exe"
) else (
    where py >nul 2>nul
    if %errorlevel%==0 (
        py -3 local_server.py
    ) else (
        python local_server.py
    )
)

if errorlevel 1 pause
