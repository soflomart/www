@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. The download page will open now. Install it and run START.bat again. & start https://nodejs.org/en/download & pause & exit /b 1)
node tools\start.js
echo.
echo Okno mozhno zakryt. Chtoby prodolzhit, zapusti START.bat snova.
pause
