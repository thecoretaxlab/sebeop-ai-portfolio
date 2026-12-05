# 작업 트리(git worktree) 준비 — Orca · Claude · Codex가 저장소를 여러 폴더로 나눠 병렬로 일할 때 폴더마다 한 번 실행한다.
# 하는 일: ① 주 저장소의 .env 복사(없을 때만) ② node_modules를 주 저장소 것에 연결(junction, 설치 없이 즉시) 또는 -Install이면 npm ci
#          ③ 폴더 이름으로 정해지는 고유 PORT(8100~8999)를 .env에 적어 개발 서버 포트 충돌을 막는다(테스트는 포트 0을 써서 원래 안 겹친다).
# 사용: 작업 트리 폴더에서  powershell -ExecutionPolicy Bypass -File scripts\worktree-setup.ps1 [-Install] [-Port 8123]
# Windows PowerShell 5.1 문법만 쓴다.
param([switch]$Install, [int]$Port = 0)
$ErrorActionPreference = "Stop"
$here = (Get-Location).Path
$lines = git worktree list --porcelain 2>$null
if (-not $lines) { throw "git 저장소가 아닙니다: $here" }
$main = ($lines | Select-Object -First 1) -replace '^worktree ', ''
$main = $main -replace '/', '\'
if ($main.TrimEnd('\') -ieq $here.TrimEnd('\')) { Write-Host "주 저장소입니다 — 여기서는 PORT만 확인합니다." }

# ① .env
if (-not (Test-Path ".env")) {
  if (Test-Path (Join-Path $main ".env")) { Copy-Item (Join-Path $main ".env") ".env"; Write-Host ".env 복사: $main\.env → .env" }
  else { Write-Host "주의: 주 저장소에 .env가 없습니다(.env.example 참고)." }
} else { Write-Host ".env 있음(그대로 둠)" }

# ② node_modules
if (-not (Test-Path "node_modules")) {
  if ($Install) { npm ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "npm ci 실패" }; Write-Host "node_modules: npm ci" }
  elseif (Test-Path (Join-Path $main "node_modules")) {
    cmd /c mklink /J node_modules "$(Join-Path $main 'node_modules')" | Out-Null
    Write-Host "node_modules: 주 저장소에 연결(junction). 의존성을 바꾸는 작업이면 -Install로 다시 실행."
  } else { npm ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "npm ci 실패" }; Write-Host "node_modules: npm ci(주 저장소에도 없음)" }
} else { Write-Host "node_modules 있음(그대로 둠)" }

# ③ PORT — 폴더 이름 해시로 8100~8999 중 하나, 쓰는 중이면 다음 번호
function Test-PortFree([int]$p) {
  try { $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $p); $l.Start(); $l.Stop(); return $true } catch { return $false }
}
if ($Port -eq 0) {
  $name = Split-Path -Leaf $here
  $h = 0; foreach ($c in $name.ToCharArray()) { $h = ($h * 31 + [int]$c) % 900 }
  $Port = 8100 + $h
}
$tries = 0
while (-not (Test-PortFree $Port) -and $tries -lt 50) { $Port = 8100 + (($Port - 8100 + 1) % 900); $tries++ }
$env = Get-Content ".env" -Raw -ErrorAction SilentlyContinue
if ($null -eq $env) { $env = "" }
if ($env -match '(?m)^PORT=') { $env = [regex]::Replace($env, '(?m)^PORT=.*$', "PORT=$Port") } else { if ($env.Length -gt 0 -and -not $env.EndsWith("`n")) { $env += "`n" }; $env += "PORT=$Port`n" }
[System.IO.File]::WriteAllText((Join-Path $here ".env"), $env, (New-Object System.Text.UTF8Encoding $false))
Write-Host "PORT=$Port (.env에 기록) → npm run web -- --no-update 로 http://localhost:$Port"
Write-Host "검사: npm run typecheck · npm test (테스트는 임시 폴더 · 포트 0을 써서 다른 작업 트리와 겹치지 않음)"
