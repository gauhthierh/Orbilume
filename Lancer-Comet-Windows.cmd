@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
if errorlevel 1 (
  echo Impossible d'ouvrir le dossier Comet.
  pause
  exit /b 1
)
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22 ou plus recent est necessaire : https://nodejs.org/
  echo Installez-le, puis relancez ce fichier.
  popd
  pause
  exit /b 1
)
node "tools\launch.cjs"
set "COMET_EXIT=%ERRORLEVEL%"
popd
if not "%COMET_EXIT%"=="0" pause
exit /b %COMET_EXIT%
