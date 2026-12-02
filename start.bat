@echo off
cd /d "%~dp0"
title YouTube Library (local test server)
node server.js --open
pause
