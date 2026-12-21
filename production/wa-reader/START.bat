@echo off
title GFive Production WhatsApp Reader
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js nahi mila. Pehle nodejs.org se Node.js LTS install karein. & pause & exit /b)
if not exist node_modules (echo Pehli baar: packages install ho rahe hain, kuch minute lagenge... & call npm install --omit=dev)
node server.js
pause
