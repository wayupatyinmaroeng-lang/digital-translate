@echo off
title Transync AI - ตั้งค่าไมโครโฟน Windows (Microphone Setup)
cd /d "%~dp0"

echo =======================================================================
echo          Transync AI - เครื่องมือช่วยตั้งค่าและแก้ปัญหาไมโครโฟน
echo =======================================================================
echo.
echo กำลังเปิดหน้าต่างตั้งค่าระบบเสียงของ Windows ให้คุณอัตโนมัติ...
echo.

echo [1/3] กำลังเปิดหน้าต่าง Sound Control Panel (แท็บ Recording / อุปกรณ์บันทึกเสียง)...
start "" control.exe mmsys.cpl,,1
timeout /t 1 /nobreak >nul

echo [2/3] กำลังเปิดหน้าต่าง Windows Sound Settings (ปรับระดับความดังไมค์ & ทดสอบเสียง)...
start ms-settings:sound
timeout /t 1 /nobreak >nul

echo [3/3] กำลังเปิดหน้าต่างสิทธิ์ไมโครโฟน Windows (Microphone Privacy Settings)...
start ms-settings:privacy-microphone

echo.
echo =======================================================================
echo  เปิดหน้าต่างตั้งค่าเรียบร้อยแล้ว! กรุณาตรวจสอบ 3 จุดสำคัญดังนี้:
echo =======================================================================
echo  1. ในหน้าต่าง "Sound" แท็บ "Recording":
echo     - ตรวจสอบว่าไมโครโฟนตัวจริง (เช่น Microphone Array / Realtek) มีเครื่องหมายถูกสีเขียว (Default Device)
echo     - ดับเบิลคลิกที่ไมค์ -> ไปที่แท็บ "Levels" -> ปรับระดับเสียงไมค์ให้เป็น 80 - 100%% (และต้องไม่มีเครื่องหมายกากบาทสีแดงปิดเสียง)
echo.
echo  2. ในหน้าต่าง "Privacy & Security > Microphone":
echo     - ตรวจสอบว่า "Microphone access" และ "Let desktop apps access your microphone" เปิดเป็น [ON]
echo.
echo  3. ในหน้าเว็บ Transync AI:
echo     - ถ้าจะพูด "ภาษาไทย" เพื่อแปลเป็นจีน ให้คลิกไอคอนไมค์ที่ฝั่งซ้าย (th -> zh) ให้เป็นสีส้ม
echo     - ถ้าจะฟัง "คนจีนพูด" เพื่อแปลเป็นไทย ให้คลิกไอคอนไมค์ที่ฝั่งขวา (zh -> th) ให้เป็นสีส้ม
echo =======================================================================
echo.
pause
