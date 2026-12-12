@echo off
chcp 65001 >nul
net session >nul 2>&1
if errorlevel 1 (
  echo Clic droit sur ce fichier, puis "Executer en tant qu administrateur".
  pause
  exit /b
)
netsh advfirewall firewall delete rule name="Equipes serveur" >nul 2>&1
netsh advfirewall firewall add rule name="Equipes serveur" dir=in action=allow protocol=TCP localport=8080 profile=any
echo.
echo C est fait : les autres ordinateurs peuvent maintenant joindre le serveur.
pause
