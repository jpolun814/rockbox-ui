@echo off
cd /d "%~dp0"
call npm run practice
if errorlevel 1 pause
