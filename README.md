# Équipes

Messagerie avec appels audio et vidéo, pour Windows et Linux.

## Installer l'appli

Va dans l'onglet **Releases** de ce dépôt et télécharge le fichier de ton système :

- Windows : `Equipes-Setup-X.Y.Z.exe`
- Linux : `Equipes-X.Y.Z-linux.AppImage` (rends-le exécutable puis double-clique) ou `Equipes-X.Y.Z-linux.deb`

L'appli installée vérifie toute seule, à chaque lancement, s'il existe une nouvelle version sur GitHub. Elle la télécharge et propose de redémarrer pour l'installer (Windows installé avec le Setup, Linux avec l'AppImage ou le .deb ; avec le .deb, le mot de passe de l'ordinateur est demandé pour installer).

## Se connecter

1. Un seul ordinateur lance le serveur (`Serveur-demarrage-auto.bat` sur Windows).
2. Sur chaque ordinateur, ouvre l'appli et tape dans « serveur » l'adresse du PC serveur, par exemple `ws://192.168.1.21:8080`.
3. Crée ton compte avec ton prénom, puis ajoute tes contacts et appelle.

Les ordinateurs doivent être sur le même réseau (même box ou même wifi).

## Depuis les sources

Il faut Node.js. Lance `Installer.bat`, puis `Equipes.bat`.
