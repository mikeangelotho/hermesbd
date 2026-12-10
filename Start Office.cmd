@echo off
setlocal EnableDelayedExpansion
pushd "%~dp0" || exit /b 1
where node >nul 2>nul
if errorlevel 1 (
  echo This launcher needs Node.js 22.18 or newer on PATH.
  pause
  popd
  exit /b 1
)
set "office_port=%~1"
set "office_peer=%~2"
set "interactive_prompt=0"
if "!office_port!"=="" (
  set "interactive_prompt=1"
  set /p "office_port=Port [3002]: "
)
if "!office_port!"=="" set "office_port=3002"
set "office_port=!office_port: =!"
set "office_port=!office_port:"=!"
if not "!office_port:~5,1!"=="" goto invalid_port
echo(!office_port!| findstr /r "^[1-9][0-9]*$" >nul
if errorlevel 1 goto invalid_port
if !office_port! GTR 65535 goto invalid_port
if "!interactive_prompt!"=="1" if "!office_peer!"=="" set /p "office_peer=Peer Mesh Office (e.g. 100.96.0.2:4000) [none]: "
set "office_peer=!office_peer: =!"
set "office_peer=!office_peer:"=!"
set "peer_arg="
if not "!office_peer!"=="" if /i not "!office_peer!"=="none" set "peer_arg=--peer !office_peer!"
if not exist "%~dp0dist\index.html" (
  echo Building production bundle...
  call npm run build
  if errorlevel 1 (
    pause
    popd
    exit /b 1
  )
)
node "%~dp0scripts\office-service.mjs" --port !office_port! !peer_arg! --open
set "office_exit=%ERRORLEVEL%"
if not "%office_exit%"=="0" pause
popd
exit /b %office_exit%

:invalid_port
echo Invalid port "!office_port!". Enter a number from 1 to 65535.
pause
popd
exit /b 1
