@echo off
cd /d "%~dp0"
if not exist "%LOCALAPPDATA%\MajaWebsiteTest\php\php.exe" (
  echo Local PHP runtime not found. See README.md for setup.
  pause
  exit /b 1
)
echo Local test site: http://127.0.0.1:8000/
echo Close this window to stop the server.
"%LOCALAPPDATA%\MajaWebsiteTest\php\php.exe" -d "extension_dir=%LOCALAPPDATA%\MajaWebsiteTest\php\ext" -d extension=pdo_sqlite -d extension=sqlite3 -d extension=gd -S 127.0.0.1:8000 -t "%~dp0"
if errorlevel 1 pause
