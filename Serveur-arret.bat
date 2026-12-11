@echo off
chcp 65001 >nul
rem Arrete le serveur et annule le demarrage automatique
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }"
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EquipesServeur.vbs" 2>nul
echo Serveur arrete et demarrage automatique retire.
pause
