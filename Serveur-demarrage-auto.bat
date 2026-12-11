@echo off
chcp 65001 >nul
rem A lancer UNE SEULE FOIS : le serveur demarrera tout seul (cache) a chaque ouverture de session Windows
set "DIR=%~dp0"
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\EquipesServeur.vbs"
> "%VBS%" echo Set sh = CreateObject("WScript.Shell")
>> "%VBS%" echo sh.CurrentDirectory = "%DIR%"
>> "%VBS%" echo sh.Run "cmd /c node server\server.js", 0, False
wscript "%VBS%"
echo.
echo C'est fait : le serveur tourne maintenant en arriere-plan et redemarrera tout seul avec Windows.
echo Tu n'as plus jamais besoin de lancer Serveur.bat.
pause
