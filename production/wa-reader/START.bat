@echo off
title GFive Production WhatsApp Reader
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js nahi mila. Pehle nodejs.org se Node.js LTS install karein. & pause & exit /b)
if not exist node_modules (echo Pehli baar: packages install ho rahe hain, kuch minute lagenge... & call npm install --omit=dev)
if /I "%1"=="auto" set NO_OPEN=1
:loop
node server.js
echo Reader band ho gaya - 20 second me dobara chalu hoga (band karne ke liye ye window close karein)...
timeout /t 20 /nobreak >nul
set NO_OPEN=1
goto loop
