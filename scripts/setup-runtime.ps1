param([string]$RuntimePath = '')

$ErrorActionPreference = 'Stop'
if (-not $RuntimePath) {
  $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  $RuntimePath = Join-Path $dshHome 'mijia\runtime'
}
$root = Split-Path -Parent $PSScriptRoot
$requirements = Join-Path $root 'requirements.txt'
if (-not (Test-Path -LiteralPath $requirements)) {
  throw "requirements.txt not found at $requirements"
}
if (-not $RuntimePath) {
  throw 'DSH_HOME is empty; pass -RuntimePath explicitly.'
}

$launcher = Get-Command python -ErrorAction Stop
Write-Host "Creating isolated Python environment at $RuntimePath"
& $launcher.Source -m venv $RuntimePath
if ($LASTEXITCODE -ne 0) { throw "venv creation failed ($LASTEXITCODE)" }

$python = Join-Path $RuntimePath 'Scripts\python.exe'
& $python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: -r $requirements
if ($LASTEXITCODE -ne 0) { throw "dependency installation failed ($LASTEXITCODE)" }

& $python -c "import mijiaAPI; print('mijiaAPI ready:', mijiaAPI.__name__)"
if ($LASTEXITCODE -ne 0) { throw 'runtime verification failed' }
Write-Host 'Runtime is ready. Restart or re-enable dsh-mijia if it was already running.'
