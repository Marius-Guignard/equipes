@echo off
chcp 65001 >nul
title Controle du serveur Equipes
cd /d "%~dp0"
:menu
cls
echo ==============================
echo    SERVEUR EQUIPES
echo ==============================
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) {Write-Host '  Etat : ALLUME' -ForegroundColor Green} else {Write-Host '  Etat : ETEINT' -ForegroundColor Red}"
powershell -NoProfile -Command "$f='server\adresse.json'; if (Test-Path $f) {$a=(Get-Content $f -Raw | ConvertFrom-Json).ws; Write-Host ('  Adresse publiee : ' + $a) -ForegroundColor Cyan} else {Write-Host '  Adresse publiee : aucune (tape 9 pour la publier)' -ForegroundColor Yellow}"
echo   (Cubix, Equipes et les sites la lisent tout seuls)
echo.
echo   1. Allumer le serveur (en arriere-plan)
echo   2. Eteindre le serveur
echo   3. Redemarrer le serveur
echo   4. Voir l'adresse a mettre dans le telephone
echo   5. Demarrage automatique avec Windows : activer
echo   6. Demarrage automatique avec Windows : desactiver
echo   7. Autoriser le pare-feu (telephone)
echo   8. Allumer en voyant la fenetre du serveur
echo   9. PUBLIER L'ADRESSE du serveur
echo   0. Quitter
echo.
set /p c=Ton choix : 
if "%c%"=="1" goto allumer
if "%c%"=="2" goto eteindre
if "%c%"=="3" goto redem
if "%c%"=="4" goto ip
if "%c%"=="5" goto autoon
if "%c%"=="6" goto autooff
if "%c%"=="7" goto fw
if "%c%"=="8" goto visible
if "%c%"=="9" goto publier
if "%c%"=="0" exit /b
goto menu

:publier
echo.
echo   1 = publier l'adresse du reseau local (automatique)
echo   2 = publier une autre adresse (ex : wss://mon-pc.ts.net)
set /p p=Ton choix : 
if "%p%"=="1" powershell -NoProfile -Command "$ip=(Get-NetIPAddress -AddressFamily IPv4 | Where-Object {$_.IPAddress -like '192.168.*'} | Select-Object -First 1).IPAddress; if(-not $ip){$ip='localhost'}; $w='ws://'+$ip+':8080'; @{ws=$w;t=[int64](([DateTimeOffset]::UtcNow).ToUnixTimeMilliseconds())} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 'server\adresse.json'; Write-Host ('Adresse publiee : '+$w) -ForegroundColor Green"
if "%p%"=="2" goto saisie
pause
goto menu

:saisie
set /p w=Tape l'adresse : 
powershell -NoProfile -Command "$w='%w%'; if($w -match '^wss?://[^\s/]+(:\d+)?/?$'){ @{ws=$w.TrimEnd('/');t=[int64](([DateTimeOffset]::UtcNow).ToUnixTimeMilliseconds())} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 'server\adresse.json'; Write-Host ('Adresse publiee : '+$w) -ForegroundColor Green } else { Write-Host 'Adresse invalide (ws://... ou wss://...)' -ForegroundColor Red }"
pause
goto menu

:allumer
powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath node -ArgumentList 'server\server.js' -WorkingDirectory '%~dp0'"
timeout /t 2 >nul
goto menu

:eteindre
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }"
timeout /t 1 >nul
goto menu

:redem
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }"
timeout /t 1 >nul
goto allumer

:ip
echo.
echo L'adresse est publiee automatiquement (option 9 pour la changer).
echo Adresses du reseau local :
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object {$_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.*'} | ForEach-Object { Write-Host ('   ws://' + $_.IPAddress + ':8080') -ForegroundColor Cyan }"
echo.
echo (prends celle qui commence par 192.168)
pause
goto menu

:autoon
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EquipesServeur.vbs"
> "%VBS%" echo Set sh = CreateObject("WScript.Shell")
>> "%VBS%" echo sh.CurrentDirectory = "%~dp0"
>> "%VBS%" echo sh.Run "cmd /c node server\server.js", 0, False
echo Active : le serveur demarrera avec Windows.
pause
goto menu

:autooff
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EquipesServeur.vbs" 2>nul
echo Desactive.
pause
goto menu

:fw
net session >nul 2>&1
if errorlevel 1 (
  echo Ferme cette fenetre, puis clic droit sur Serveur.bat ^> Executer en tant qu'administrateur.
  pause
  goto menu
)
netsh advfirewall firewall delete rule name="Equipes serveur" >nul 2>&1
netsh advfirewall firewall add rule name="Equipes serveur" dir=in action=allow protocol=TCP localport=8080 profile=any
echo Pare-feu autorise.
pause
goto menu

:visible
echo Le serveur tourne. Ferme cette fenetre pour l'arreter.
node server\server.js
pause
goto menu
