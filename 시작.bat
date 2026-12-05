@echo off
title 세법 검색 서버
cd /d "%~dp0"

rem 세법 검색 서버를 켠다. 이 창을 닫으면 서버도 꺼진다(최소화해 두면 된다).

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js가 설치되어 있지 않습니다.
  echo  잠시 뒤 열리는 nodejs.org 에서 왼쪽 LTS 버튼으로 설치 파일을 받아
  echo  "다음"만 눌러 설치한 뒤, 이 파일을 다시 더블클릭하세요.
  echo.
  start "" https://nodejs.org/ko
  pause
  exit /b 1
)

if not exist ".env" (
  echo.
  echo  .env 파일이 없습니다. 개발 PC의 .env 파일을 이 폴더에 넣어 주세요.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo  처음 실행이라 필요한 파일을 설치합니다. 1분쯤 걸립니다...
  call npm ci --no-audit --no-fund >nul
)

echo.
echo  세법 검색 서버를 켭니다. 이 창은 닫지 말고 최소화해 두세요.
echo  처음 켤 때 "Windows 보안 경고" 창이 뜨면 [개인 네트워크]에 체크하고 [액세스 허용]을 누르세요.
echo  (그래야 다른 PC에서 접속할 수 있습니다)
echo.
start "" /b cmd /c "timeout /t 12 >nul & start http://localhost:8080"
node --env-file-if-exists=.env src/web/server.ts
echo.
echo  서버가 멈췄습니다. 이 창의 메시지를 캡처해서 알려 주세요.
pause
