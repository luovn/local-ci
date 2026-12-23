@echo off
node "%~dp0local-ci.mjs" %*
exit /b %ERRORLEVEL%
