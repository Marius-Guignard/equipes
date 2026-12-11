@echo off
cd /d "%~dp0"
rem Demarre le serveur tout seul (cache) s'il ne tourne pas deja
powershell -NoProfile -Command "if(-not (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue)){Start-Process -WindowStyle Hidden node -ArgumentList 'server\server.js' -WorkingDirectory '%~dp0'}"
call npm start
