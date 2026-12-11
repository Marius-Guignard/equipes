@echo off
cd /d "%~dp0"
rem Ouvre une deuxieme fenetre avec un profil separe (pour tester avec 2 comptes sur le meme PC)
powershell -NoProfile -Command "if(-not (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue)){Start-Process -WindowStyle Hidden node -ArgumentList 'server\server.js' -WorkingDirectory '%~dp0'}"
call npm run start2
