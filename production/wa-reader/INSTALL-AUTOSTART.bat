@echo off
cd /d "%~dp0"
set "SC=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\GFive Production Reader.lnk"
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:SC);$s.TargetPath='%~dp0START.bat';$s.Arguments='auto';$s.WorkingDirectory='%~dp0';$s.WindowStyle=7;$s.Description='GFive Production WhatsApp Reader';$s.Save()"
if exist "%SC%" (echo. & echo Auto start lag gaya. Ab computer chalu hote hi GFive Production Reader apne aap shuru hoga. & echo Page: http://localhost:3100) else (echo Auto start nahi laga - is file par right click karke Run as administrator karein.)
echo.
pause
