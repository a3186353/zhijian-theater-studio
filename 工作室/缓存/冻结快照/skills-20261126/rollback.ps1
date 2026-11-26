param()
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
$src = Join-Path $root "skills-backup-20261126"
$dst = Join-Path $root ".agents\skills"
if (-not (Test-Path $src)) { throw "Missing backup: $src" }
if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
Copy-Item -Recurse -Force $src $dst
Write-Host "Restored .agents\skills from $src successfully."
