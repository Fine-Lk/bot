@echo off
title ICT Signal Bot (PC mode)
cd /d %~dp0
echo ICT Signal Bot starting... keep this window open.
node bot\local-runner.js
pause
