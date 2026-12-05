@echo off
chcp 65001 >nul
setlocal EnableExtensions
set "PYTHONUTF8=1"

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"
pushd "%ROOT_DIR%" >nul 2>&1
if errorlevel 1 goto :ERR_DIR

echo ==============================================================
echo   林小呆 · 智能外卖助手  一键启动
echo ==============================================================
echo.

echo [1/6] 检查 Python 环境...
if exist ".venv\Scripts\python.exe" goto :CHECK_NODE
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>&1
if errorlevel 1 goto :ERR_PYTHON
echo       已检测到系统 Python 3.10+。
goto :CHECK_NODE

:ERR_PYTHON
echo.
echo [提示] 未检测到可用的 Python 3.10 或更高版本。
echo        1. 请打开官网下载并安装：https://www.python.org/downloads/
echo        2. 安装界面底部请务必勾选「Add python.exe to PATH」
echo        3. 安装完成后，重新双击本文件 start.bat 即可。
echo.
pause
popd
exit /b 1

:CHECK_NODE
echo [2/6] 检查 Node.js 与 npm 环境...
node -v >nul 2>&1
if errorlevel 1 goto :ERR_NODE
call npm -v >nul 2>&1
if errorlevel 1 goto :ERR_NODE
echo       已检测到 Node.js 与 npm。
goto :CHECK_VENV

:ERR_NODE
echo.
echo [提示] 未检测到可用的 Node.js (18+) 或 npm。
echo        1. 请打开官网下载 LTS 长期支持版：https://nodejs.org/
echo        2. 按默认选项一路下一步完成安装
echo        3. 安装完成后，重新双击本文件 start.bat 即可。
echo.
pause
popd
exit /b 1

:CHECK_VENV
echo [3/6] 检查后端运行环境 (.venv)...
if exist ".venv\Scripts\python.exe" goto :VERIFY_PY_DEPS
echo       首次启动正在创建独立 Python 环境，请稍等...
python -m venv .venv
if errorlevel 1 goto :ERR_VENV
echo       正在安装后端依赖包（首次大约需要 1~2 分钟）...
".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
if errorlevel 1 goto :ERR_PIP
goto :CHECK_NODE_MODULES

:VERIFY_PY_DEPS
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, sqlalchemy, playwright" >nul 2>&1
if not errorlevel 1 goto :CHECK_NODE_MODULES
echo       正在补齐缺少的后端依赖包...
".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
if errorlevel 1 goto :ERR_PIP
goto :CHECK_NODE_MODULES

:ERR_VENV
echo.
echo [提示] 创建 Python 虚拟环境失败，请确认当前目录有写入权限后重试。
echo.
pause
popd
exit /b 1

:ERR_PIP
echo.
echo [提示] 安装后端依赖失败，请检查电脑网络是否通畅后重新双击 start.bat。
echo.
pause
popd
exit /b 1

:CHECK_NODE_MODULES
echo [4/6] 检查前端页面依赖 (node_modules)...
if exist "node_modules" goto :CHECK_BROWSER
echo       首次启动正在安装前端依赖 (npm install)，请耐心等待...
call npm install
if errorlevel 1 goto :ERR_NPM
goto :CHECK_BROWSER

:ERR_NPM
echo.
echo [提示] 安装前端依赖失败，请检查电脑网络后重新双击 start.bat。
echo.
pause
popd
exit /b 1

:CHECK_BROWSER
echo [5/6] 检查本机浏览器内核 (Edge / Chrome)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$paths = @(" ^
  "  'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'," ^
  "  'C:\Program Files\Microsoft\Edge\Application\msedge.exe'," ^
  "  (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe')," ^
  "  'C:\Program Files\Google\Chrome\Application\chrome.exe'," ^
  "  'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'," ^
  "  (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')" ^
  ");" ^
  "$found = $false;" ^
  "foreach ($p in $paths) { if ($p -and (Test-Path -LiteralPath $p)) { $found = $true; break } };" ^
  "if (-not $found) { if ((Get-Command msedge -ErrorAction SilentlyContinue) -or (Get-Command chrome -ErrorAction SilentlyContinue)) { $found = $true } };" ^
  "if (-not $found) {" ^
  "  foreach ($key in @(" ^
  "    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe'," ^
  "    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe'," ^
  "    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'," ^
  "    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'" ^
  "  )) {" ^
  "    try { $v = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).'(default)'; if ($v -and (Test-Path -LiteralPath $v.Trim([char]34))) { $found = $true; break } } catch {}" ^
  "  }" ^
  "};" ^
  "if ($found) { exit 0 } else { exit 1 }"
if not errorlevel 1 goto :CHECK_PORTS
echo       未检测到 Edge 或 Chrome，正在自动下载轻量内置浏览器内核（仅首次需要）...
if exist ".venv\Scripts\playwright.exe" goto :INSTALL_PW_EXE
".venv\Scripts\python.exe" -m playwright install chromium
if errorlevel 1 goto :ERR_BROWSER
goto :CHECK_PORTS

:INSTALL_PW_EXE
".venv\Scripts\playwright.exe" install chromium
if errorlevel 1 goto :ERR_BROWSER
goto :CHECK_PORTS

:ERR_BROWSER
echo.
echo [提示] 自动下载浏览器内核失败，建议安装 Microsoft Edge 或检查网络后重试。
echo.
pause
popd
exit /b 1

:CHECK_PORTS
echo [6/6] 安全检查 8000 / 5173 端口并启动服务...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$allowed = @('python', 'python3', 'pythonw', 'node');" ^
  "$blocked = $false;" ^
  "foreach ($port in @(8000, 5173)) {" ^
  "  $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue;" ^
  "  if (-not $conns) { continue }" ^
  "  $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique;" ^
  "  foreach ($procId in $pids) {" ^
  "    if ($procId -le 4) { continue }" ^
  "    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue;" ^
  "    if (-not $proc) { continue }" ^
  "    $name = $proc.ProcessName.ToLower();" ^
  "    if ($allowed -contains $name) {" ^
  "      Write-Host ('      已清理旧服务进程：端口 ' + $port + ' (' + $proc.ProcessName + ', PID ' + $procId + ')');" ^
  "      Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue;" ^
  "    } else {" ^
  "      Write-Host ('[警告] 端口 ' + $port + ' 正被其他程序占用：' + $proc.ProcessName + ' (PID ' + $procId + ')');" -ForegroundColor Yellow;" ^
  "      Write-Host '       为保护系统安全未自动关闭该程序，请手动关闭后再重新双击 start.bat。' -ForegroundColor Yellow;" ^
  "      $blocked = $true;" ^
  "    }" ^
  "  }" ^
  "};" ^
  "if ($blocked) { exit 2 } else { exit 0 }"
if errorlevel 2 goto :ERR_PORT

echo       正在启动后端服务 (http://0.0.0.0:8000，支持同 Wi-Fi 手机与小程序直连)...
start "Linxiaodai Backend (8000)" /D "%ROOT_DIR%" cmd /k "chcp 65001 >nul & set PYTHONUTF8=1 & .venv\Scripts\python.exe -m uvicorn backend.app:app --host 0.0.0.0 --port 8000"

echo       正在启动前端页面 (http://0.0.0.0:5173)...
start "Linxiaodai Frontend (5173)" /D "%ROOT_DIR%" cmd /k "chcp 65001 >nul & set PYTHONUTF8=1 & npx vite --host 0.0.0.0 --port 5173"

echo.
echo       正在等待前后端服务就绪（最多 45 秒）...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$deadline = (Get-Date).AddSeconds(45);" ^
  "$backendOk = $false; $frontendOk = $false; $sec = 0;" ^
  "while ((Get-Date) -lt $deadline) {" ^
  "  if (-not $backendOk) {" ^
  "    try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8000/api/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 400) { $backendOk = $true } } catch {}" ^
  "  }" ^
  "  if (-not $frontendOk) {" ^
  "    try { $r2 = Invoke-WebRequest -Uri 'http://127.0.0.1:5173' -UseBasicParsing -TimeoutSec 2; if ($r2.StatusCode -ge 200 -and $r2.StatusCode -lt 400) { $frontendOk = $true } } catch {}" ^
  "  }" ^
  "  if ($backendOk -and $frontendOk) { Write-Host '      后端与前端均已就绪！'; exit 0 }" ^
  "  $sec++;" ^
  "  if (($sec %% 3) -eq 1) {" ^
  "    $bTxt = if ($backendOk) { '就绪' } else { '启动中' };" ^
  "    $fTxt = if ($frontendOk) { '就绪' } else { '启动中' };" ^
  "    Write-Host ('      等待中 (' + $sec + 's/45s)... 后端：' + $bTxt + ' ｜ 前端：' + $fTxt);" ^
  "  }" ^
  "  Start-Sleep -Seconds 1;" ^
  "};" ^
  "Write-Host ('[提示] 等待超时：后端=' + $backendOk + '，前端=' + $frontendOk + '。请查看新打开的两个黑色窗口中是否有报错提示。') -ForegroundColor Yellow;" ^
  "exit 1"
if errorlevel 1 goto :ERR_WAIT

start "" "http://127.0.0.1:5173"
echo.
echo ==============================================================
echo   林小呆已启动成功！
echo   电脑浏览器：http://127.0.0.1:5173
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ip=(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch 'Loopback|vEthernet|WSL|Bluetooth|Hyper-V' -and $_.IPAddress -match '^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)' } | Select-Object -First 1 -ExpandProperty IPAddress); if ($ip) { Write-Host ('  手机同 Wi-Fi 浏览器：http://' + $ip + ':5173'); Write-Host ('  小程序真机后端地址：http://' + $ip + ':8000') }"
echo ==============================================================
echo.
echo   点「免注册 · 一键快速体验」进入，再点顶部「连接美团」即可扫码同步附近真店
echo.
echo   温馨提示：使用期间请保持新打开的两个服务窗口运行，关闭即停止服务。
echo.
popd
endlocal
exit /b 0

:ERR_PORT
echo.
pause
popd
endlocal
exit /b 1

:ERR_WAIT
echo.
echo   如果窗口仍在慢慢加载，也可以稍等几秒后手动打开：http://127.0.0.1:5173
echo.
pause
popd
endlocal
exit /b 1

:ERR_DIR
echo.
echo [提示] 无法进入项目目录，请将文件解压到本机磁盘后再双击运行。
echo.
pause
endlocal
exit /b 1
