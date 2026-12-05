@echo off
cd /d "%~dp0"

rem PC를 켜고 로그인하면 세법 검색 서버가 저절로 켜지게 한다(시작프로그램 폴더에 실행 파일을 하나 둔다).
rem 끄려면 "자동시작 끄기.bat"을 더블클릭한다.

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
(
  echo @echo off
  echo cd /d "%~dp0"
  echo start "세법 검색 서버" /min cmd /c "%~dp0시작.bat"
) > "%STARTUP%\세법검색 서버.bat"

echo.
echo  등록했습니다. 다음부터 이 PC에 로그인하면 서버가 최소화된 창으로 켜집니다.
echo  (등록 위치: %STARTUP%)
echo.
pause
