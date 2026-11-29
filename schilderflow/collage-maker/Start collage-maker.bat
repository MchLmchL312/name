@echo off
rem Start de lokale server van Collage en Embleem en opent de app in de browser.
rem Laat dit venster open zolang je met de collage werkt.
cd /d "%~dp0"
where py >nul 2>nul && (py werkruimte_server.py) || (python werkruimte_server.py)
pause
