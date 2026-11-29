@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0inkleuren\bediening.ps1" -Actie start
if errorlevel 1 pause
