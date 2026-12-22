@echo off
rem Double-click: starts the Build Optimizer and opens it in the browser.
title Build Optimizer
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed: https://nodejs.org & pause & exit /b 1)
start "" http://localhost:7317
node tools\optimizer\server.js %*
pause
