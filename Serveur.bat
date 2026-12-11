@echo off
chcp 65001 >nul
title Serveur Equipes
echo Le serveur tourne. Laisse cette fenetre ouverte.
node server\server.js
pause
