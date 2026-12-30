@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist "node_modules" (
  echo [SmartScan Pro] Dang cai dat thu vien lan dau...
  call npm.cmd install
)

if not exist "dist\index.html" (
  echo [SmartScan Pro] Dang dong goi giao dien Web & Android PWA...
  call npm.cmd run build
)

echo [SmartScan Pro] Dang khoi dong may chu quet tai lieu & dong bo Wi-Fi...
start "" http://localhost:5175
node server.mjs
pause
