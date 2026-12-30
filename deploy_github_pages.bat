@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo [1/3] Dang dong goi Web React (dist)...
call npm.cmd run build
if errorlevel 1 exit /b 1

echo [2/3] Dang chuan bi thu muc gh-pages...
type nul > "dist\.nojekyll"
copy /Y "dist\index.html" "dist\404.html" >nul

echo [3/3] Dang day ban Web moi len GitHub Pages...
pushd dist
git init -b gh-pages
git config user.name "dung7289"
git config user.email "67421307+dung7289@users.noreply.github.com"
git add -A
git commit -m "Deploy SmartScan Pro to GitHub Pages"
git push -f https://github.com/dung7289/smartscan-pro.git gh-pages
set "PUSH_ERR=%ERRORLEVEL%"
popd
rmdir /S /Q "dist\.git" >nul 2>&1

if not "%PUSH_ERR%"=="0" (
  echo [LOI] Push that bai! Hay kiem tra ket noi mang hoac dang nhap gh.
  pause
  exit /b %PUSH_ERR%
)

echo.
echo [THANH CONG] Web Online se cap nhat sau ~30 giay tai:
echo   https://dung7289.github.io/smartscan-pro/
pause
