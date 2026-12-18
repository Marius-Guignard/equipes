@echo off
chcp 65001 >nul
"%ProgramFiles%\Tailscale\tailscale.exe" funnel reset
echo Le serveur n'est plus visible sur internet (il tourne toujours sur ton PC).
pause
