@echo off
setlocal
cd /d "%~dp0"
node "%~dp0excel-ui-replay.cjs" --forced-fallback
set "replay_rc=%errorlevel%"
pause
exit /b %replay_rc%
