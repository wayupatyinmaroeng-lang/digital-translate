@echo off
title Digital Translate - Push to GitHub
cd /d "%~dp0"

echo ========================================================
echo   Digital Translate - อัปโหลดโค้ดขึ้น GitHub
echo   Repository: https://github.com/wayupatyinmaroeng-lang/digital-translate.git
echo ========================================================
echo.
echo กำลังส่งโค้ดขึ้น GitHub (หากมีหน้าต่างล็อกอินเด้งขึ้นมา ให้กด Sign in with browser)...
echo.

git push -u origin main

echo.
if %ERRORLEVEL% EQU 0 (
    echo ========================================================
    echo   [สำเร็จ!] อัปโหลดโค้ดขึ้น GitHub เรียบร้อยแล้วครับ!
    echo ========================================================
) else (
    echo ========================================================
    echo   [แจ้งเตือน] หากยังไม่ได้ล็อกอิน กรุณากด Sign in แล้วลองรันใหม่อีกครั้ง
    echo ========================================================
)
echo.
pause
