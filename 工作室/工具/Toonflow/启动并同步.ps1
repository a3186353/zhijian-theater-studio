[CmdletBinding()]
param(
    [string]$Workspace,
    [string]$InstallRoot = $(if ($env:TOONFLOW_INSTALL_ROOT) { $env:TOONFLOW_INSTALL_ROOT } else { 'D:\stable' })
)

$ErrorActionPreference = 'Stop'
if (-not $Workspace) {
    throw "请通过 -Workspace 传入当前剧目的 Toonflow 工作区目录，例如：-Workspace '项目\<编号>\生产过程\制作准备\Toonflow工作区'"
}
$workspacePath = (Resolve-Path -LiteralPath $Workspace).ProviderPath
$resolvedRealWorkspace = & node.exe -e "console.log(require('node:fs').realpathSync(process.argv[1]))" $workspacePath 2>$null
if ($LASTEXITCODE -eq 0 -and $resolvedRealWorkspace) {
    $workspacePath = $resolvedRealWorkspace.Trim()
}
$installPath = (Resolve-Path -LiteralPath $InstallRoot).ProviderPath
$binPath = Join-Path $installPath 'app\bin'
$startupExe = Join-Path $installPath 'app\Resources\app\startupLauncher.exe'
$launcherExe = Join-Path $binPath 'launcher.exe'
$bunExe = Join-Path $binPath 'bun.exe'
$taskRoot = Join-Path $installPath 'data\mediaTasks'
$syncScript = Join-Path $PSScriptRoot '同步生图记录.mjs'

foreach ($file in @($startupExe, $launcherExe, $bunExe, $syncScript)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "无法启动 Toonflow 生图记录同步，缺少文件 $file"
    }
}

function Get-ToonflowLauncher {
    Get-Process -Name launcher -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -ieq $launcherExe } |
        Select-Object -First 1
}

# 同一工作区的同步器共用一个临时互斥锁。启动进程退出时系统会释放锁。
$sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
    $normWorkspaceKeySource = $workspacePath.TrimEnd('\', '/').ToLowerInvariant()
    $workspaceKey = [BitConverter]::ToString($sha256.ComputeHash(
        [Text.Encoding]::UTF8.GetBytes($normWorkspaceKeySource)
    )).Replace('-', '')
} finally {
    $sha256.Dispose()
}

$mutex = [System.Threading.Mutex]::new($false, "Local\ToonflowImageHistory-$workspaceKey")
$locked = $false
try {
    try {
        $locked = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $locked = $true
    }
    if (-not $locked) { return }

    $launcher = Get-ToonflowLauncher
    if (-not $launcher) {
        $starting = Get-Process -Name startupLauncher -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -ieq $startupExe } |
            Select-Object -First 1
        if (-not $starting) {
            Start-Process -FilePath $startupExe -WorkingDirectory $binPath -WindowStyle Normal
        }
        $startupTimer = [System.Diagnostics.Stopwatch]::StartNew()
        do {
            Start-Sleep -Milliseconds 500
            $launcher = Get-ToonflowLauncher
        } until ($launcher -or $startupTimer.Elapsed.TotalSeconds -ge 30)
        if (-not $launcher) {
            throw '30 秒内未找到 Toonflow 客户端进程，请检查应用是否已打开。'
        }
    }

    # Start-Process 接收 Windows 命令行。引号内路径结尾的反斜杠需要加倍。
    $quotedPaths = @($syncScript, $workspacePath, $taskRoot) | ForEach-Object {
        '"' + ($_ -replace '(\\+)$', '$1$1') + '"'
    }
    $arguments = "run $($quotedPaths[0]) --workspace $($quotedPaths[1]) --task-root $($quotedPaths[2]) --watch --host-pid $($launcher.Id)"
    $sync = Start-Process -FilePath $bunExe -ArgumentList $arguments -WorkingDirectory $binPath -WindowStyle Hidden -PassThru -Wait
    if ($sync.ExitCode -ne 0) {
        throw "Toonflow 生图记录同步退出，代码 $($sync.ExitCode)。"
    }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
