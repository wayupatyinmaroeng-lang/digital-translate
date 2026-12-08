@echo off
title Digital Translate - Real-time AI Translator
cd /d "%~dp0"

echo ========================================================
echo     Starting Digital Translate (SaaS & SQLite Edition)
echo ========================================================
echo.

where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Node.js is not found in PATH!
    echo Please install Node.js from https://nodejs.org or check your PATH.
    pause
    exit /b 1
)

echo [1/2] Starting translation proxy server on http://localhost:3000 ...
start /B node server.js

echo [2/2] Waiting for server to initialize...
timeout /t 2 /nobreak >nul

echo [DONE] Opening browser...
start "" http://localhost:3000

echo.
echo ========================================================
echo   Server is running successfully!
echo   Keep this window open while using the application.
echo   Press Ctrl+C to stop.
echo ========================================================
echo.

node server.js
