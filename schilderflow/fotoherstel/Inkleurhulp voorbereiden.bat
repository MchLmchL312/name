@echo off
echo Eenmalig lokale inkleurhulp voorbereiden. Alleen model en pakketten worden gedownload, geen foto's verzonden.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0inkleuren\bediening.ps1" -Actie setup
pause
