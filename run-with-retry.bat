@echo off
rem Runs a command and restarts it when it ends with an error.
rem Usage: run-with-retry.bat <command> [arguments]     (used by start-all.bat)
setlocal
rem Restarts allowed in a row, and seconds to wait before each one
set "MAX_RETRIES=10"
set "RETRY_DELAY=10"
rem A run that lasted at least this many seconds gets a fresh set of retries
set "RESET_AFTER=300"
set "RETRIES=0"

:run
call :now STARTED
call %*
set "CODE=%ERRORLEVEL%"
call :now ENDED

if "%CODE%"=="0" (
    echo.
    echo [launcher] Finished without an error. Not restarting.
    goto :end
)
rem -1073741510 is Windows' exit code for a program stopped with Ctrl+C
if "%CODE%"=="-1073741510" (
    echo.
    echo [launcher] Stopped with Ctrl+C. Not restarting.
    goto :end
)

set /a RAN=ENDED-STARTED
if %RAN% geq %RESET_AFTER% set "RETRIES=0"
if %RETRIES% geq %MAX_RETRIES% (
    echo.
    echo [launcher] %TIME:~0,8% Failed again, exit code %CODE%. Gave up after %MAX_RETRIES% retries.
    goto :end
)
set /a RETRIES+=1
echo.
echo [launcher] %TIME:~0,8% Failed, exit code %CODE%. Retry %RETRIES% of %MAX_RETRIES% in %RETRY_DELAY% seconds. Ctrl+C cancels.
"%SystemRoot%\System32\timeout.exe" /t %RETRY_DELAY% /nobreak
if errorlevel 1 goto :end
goto :run

:end
echo [launcher] To run it again, type: %*
exit /b %CODE%

:now
for /f %%T in ('powershell -NoProfile -Command "[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()"') do set "%1=%%T"
exit /b
