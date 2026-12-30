@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "JAVA_HOME=C:\Users\DELL\AppData\Local\Programs\temurin-jdk-17\jdk-17.0.21.1+2"
set "ANDROID_HOME=C:\Users\DELL\AppData\Local\Android\Sdk"
set "ANDROID_SDK_ROOT=C:\Users\DELL\AppData\Local\Android\Sdk"
set "PATH=%JAVA_HOME%\bin;%PATH%"

echo [1/3] Dang dong goi Web React...
call npm.cmd run build
if errorlevel 1 exit /b 1

echo [2/3] Dang dong bo Capacitor sang Android...
call npx.cmd cap sync android
if errorlevel 1 exit /b 1

echo [3/3] Dang bien dich file SmartScan-Pro.apk...
set "MAP_DRV="
for %%D in (Z Y X W V U T S R Q P O N M L) do (
  if not exist "%%D:\" (
    set "MAP_DRV=%%D:"
    goto :found_drv
  )
)
:found_drv
if defined MAP_DRV (
  subst %MAP_DRV% "%~dp0."
  pushd %MAP_DRV%\android
  call gradlew.bat assembleRelease
  set "GR_ERR=%ERRORLEVEL%"
  popd
  subst %MAP_DRV% /D >nul
  if not "%GR_ERR%"=="0" exit /b %GR_ERR%
) else (
  cd android
  call gradlew.bat assembleRelease
  if errorlevel 1 exit /b 1
  cd ..
)

copy /Y "android\app\build\outputs\apk\release\app-release.apk" "SmartScan-Pro.apk" >nul
echo.
echo [THANH CONG] Da tao file: %~dp0SmartScan-Pro.apk
pause
