@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\.bin\vite.cmd" (
  call npm.cmd ci
  if errorlevel 1 goto problem
)
if not exist "dist\sw.js" (
  call npm.cmd run build
  if errorlevel 1 goto problem
)
call npm.cmd start -- --open
if not errorlevel 1 exit /b
:problem
echo If FinDay is already running, open http://127.0.0.1:4173/
pause
