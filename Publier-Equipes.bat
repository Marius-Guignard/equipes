@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Publier Equipes
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js n est pas installe.
  pause
  exit /b
)
if exist token-github.txt goto ok
if exist token-github.txt.txt goto ok
echo.
echo ===== PREMIERE FOIS : il faut un "jeton" GitHub =====
echo.
echo Une page GitHub va s ouvrir. Sur cette page :
echo   1. Descends tout en bas et clique sur "Generate token".
echo   2. Copie le jeton affiche ^(il commence par ghp_^).
echo   3. Cree un fichier texte nomme token-github.txt dans ce dossier,
echo      colle le jeton dedans, enregistre. Ne le montre a personne.
echo.
start "" "https://github.com/settings/tokens/new?scopes=repo,workflow&description=Equipes-publier-v2&default_expires_at=90"
echo Quand c est fait, relance Publier-Equipes.bat.
echo.
pause
exit /b
:ok
node publier.js
echo.
pause
