@echo off
chcp 65001 >nul
title Serveur Equipes en ligne (Tailscale)
cd /d "%~dp0"
set "TS=%ProgramFiles%\Tailscale\tailscale.exe"
if not exist "%TS%" (
  echo Tailscale n'est pas installe.
  echo 1. Va sur https://tailscale.com/download et installe-le.
  echo 2. Ouvre Tailscale et connecte-toi avec ton compte Google ou Microsoft.
  echo 3. Relance ce fichier.
  pause
  exit /b
)
echo.
echo [1/3] Le serveur Equipes...
powershell -NoProfile -Command "if (-not (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue)) { Start-Process -WindowStyle Hidden -FilePath node -ArgumentList 'server\server.js' -WorkingDirectory '%~dp0' ; Start-Sleep 2 }"
echo     ok (port 8080)
echo.
echo [2/3] Ouverture sur internet avec Tailscale Funnel...
"%TS%" funnel --bg 8080
echo.
echo [3/3] Ton adresse :
powershell -NoProfile -Command "$j = & '%TS%' status --json | ConvertFrom-Json; $d = $j.Self.DNSName.TrimEnd('.'); if ($d) { Write-Host ('   wss://' + $d) -ForegroundColor Cyan } else { Write-Host '   (connecte-toi d abord dans l appli Tailscale)' -ForegroundColor Yellow }"
echo.
echo Si un lien https://login.tailscale.com/... s'affiche plus haut : ouvre-le, clique pour
echo activer "Funnel", puis relance ce fichier.
echo.
echo Copie l'adresse wss://... dans Gerer-acces.bat (touche V), puis republie le site.
echo Garde le PC allume pour que ca marche. Pour arreter : Serveur-en-ligne-arret.bat
echo.
pause
