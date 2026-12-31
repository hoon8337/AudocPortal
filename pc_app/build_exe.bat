@echo off
chcp 65001 > nul
echo ============================================
echo  AuDoc 공유폴더 포털 PC 프로그램(.exe) 빌드
echo ============================================
pip install -r requirements.txt
pyinstaller --noconsole --onefile --icon=audoc_icon.ico --name "AuDoc_Drive_Portal" AuDoc_Drive_Portal.py
echo.
echo 빌드 완료! dist\AuDoc_Drive_Portal.exe 파일을 배포하세요.
pause
