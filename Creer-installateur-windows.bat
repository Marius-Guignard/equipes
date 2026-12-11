@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Creation de l installateur Windows (Setup)... cela peut prendre plusieurs minutes.
call npm install
call npm run dist:win
echo.
echo Termine : l installateur est dans le dossier "dist" (Equipes Setup 1.0.0.exe).
pause
