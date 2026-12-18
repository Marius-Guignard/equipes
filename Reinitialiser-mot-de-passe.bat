@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) { exit 1 }"
if errorlevel 1 (
  echo Le serveur tourne encore. Eteins-le d abord : Serveur.bat puis choix 2.
  pause
  exit /b
)
node reinitialiser-mot-de-passe.js
pause
