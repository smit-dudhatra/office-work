@echo off
rem Starts all office-work projects, each in its own CMD tab of one Windows Terminal window.
rem "cmd /k" keeps a tab open after its program stops, so errors stay readable.
rem run-with-retry.bat restarts a program that fails: 10 seconds apart, at most 10 times.
rem To add a project: copy a new-tab line; every line except the last ends with ; ^
setlocal
set "ROOT=%~dp0."

start "" wt.exe -w new ^
 new-tab --title "pasted-positions" --suppressApplicationTitle -d "%ROOT%\pasted-positions" cmd /k "%ROOT%\run-with-retry.bat" npm run dev ; ^
 new-tab --title "pcr-chart" --suppressApplicationTitle -d "%ROOT%\pcr-chart" cmd /k "%ROOT%\run-with-retry.bat" npm run dev ; ^
 new-tab --title "high-low-break-alert" --suppressApplicationTitle -d "%ROOT%" cmd /k "%ROOT%\run-with-retry.bat" python high-low-break-alert.py ; ^
 new-tab --title "angel_nifty_oi" --suppressApplicationTitle -d "%ROOT%" cmd /k "%ROOT%\run-with-retry.bat" python angel_nifty_oi.py
