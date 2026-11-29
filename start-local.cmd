@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22 or newer is required. See README.md.
  pause
  exit /b 1
)
if not exist "node_modules\ws\package.json" (
  call npm ci --ignore-scripts
  if errorlevel 1 exit /b 1
)
echo Open http://127.0.0.1:8788/ in two separate browser tabs.
call npm start
pause
