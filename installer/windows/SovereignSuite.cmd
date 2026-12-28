@echo off
setlocal
set "ROOT=%~dp0"
"%ROOT%runtime\node.exe" "%ROOT%suite-launcher.mjs" %*
