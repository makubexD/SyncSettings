# Time mksync's commands in a throwaway home and a fresh clone (dev only).
#
# Usage, in Windows PowerShell 5.1:
#   tools\bench.ps1 [-Engine <path>] [-Runs <n>] [-Origin <url>]
#
# Prints one line per command: its median in milliseconds, then every run.
# The last line times `git fetch -q origin master` alone. USERPROFILE, HOME,
# LOCALAPPDATA and APPDATA point at the temp folder while it runs and are put
# back after; the folder is deleted at the end. Default engine: dist\mksync.exe. It never turns on
# core.fsmonitor: its daemon outlives the run and hangs the VM's job runner.
# -Origin clones another URL than this repo's origin: the VM's copy of the repo
# has no .git (tests/windows-vm/README.md).

param(
    [string]$Engine = '',
    [int]$Runs = 5,
    [string]$Origin = ''
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if ($Engine -eq '') {
    $Engine = Join-Path $repo 'dist\mksync.exe'
}
if ($Runs -lt 1) {
    Write-Error "bench: -Runs: $Runs is not a positive number"
    exit 2
}
if (-not (Test-Path -LiteralPath $Engine -PathType Leaf)) {
    Write-Error "bench: -Engine: $Engine is not a file"
    exit 2
}
$Engine = (Resolve-Path -LiteralPath $Engine).Path
# PowerShell names ignore case, so the URL gets its own name, not $origin.
$cloneUrl = $Origin
if ($cloneUrl -eq '') {
    $ErrorActionPreference = 'Continue'
    $cloneUrl = (& git -C $repo remote get-url origin 2>$null)
    $ErrorActionPreference = 'Stop'
}
if ([string]::IsNullOrEmpty($cloneUrl)) {
    Write-Error 'bench: this repo has no origin'
    exit 2
}

$work = Join-Path ([IO.Path]::GetTempPath()) ("mksync-bench-" + [Guid]::NewGuid().ToString('N'))
$homeDir = Join-Path $work 'home'
$clone = Join-Path $work 'clone'
New-Item -ItemType Directory -Path $homeDir -Force | Out-Null

$savedProfile = $env:USERPROFILE
$savedHome = $env:HOME
$savedLocalAppData = $env:LOCALAPPDATA
$savedAppData = $env:APPDATA
$savedLocation = Get-Location

# The median of the numbers given (the lower middle one for an even count).
function Get-Median([long[]]$Values) {
    $sorted = $Values | Sort-Object
    return @($sorted)[[int][Math]::Floor(($sorted.Count - 1) / 2)]
}

# Runs the command $Runs times with stdin empty and output dropped.
function Measure-Runs([string]$Label, [string]$File, [string[]]$Arguments) {
    $times = New-Object System.Collections.Generic.List[long]
    for ($i = 0; $i -lt $Runs; $i++) {
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $null | & $File @Arguments *> $null
        $watch.Stop()
        $times.Add($watch.ElapsedMilliseconds)
    }
    $median = Get-Median $times.ToArray()
    '{0,-12} {1,6} ms  ({2})' -f $Label, $median, ($times -join ' ')
}

try {
    $env:USERPROFILE = $homeDir
    $env:HOME = $homeDir
    # mksync keeps its state under LOCALAPPDATA: point both AppData folders
    # into the temp home so no command reads the real machine's state.
    $env:LOCALAPPDATA = Join-Path $homeDir 'AppData\Local'
    $env:APPDATA = Join-Path $homeDir 'AppData\Roaming'
    New-Item -ItemType Directory -Path $env:LOCALAPPDATA, $env:APPDATA -Force | Out-Null
    & git clone -q $cloneUrl $clone
    if ($LASTEXITCODE -ne 0) {
        # The URL is never printed: it could carry a token.
        throw 'bench: cloning the origin failed'
    }
    Set-Location -LiteralPath $clone
    $ErrorActionPreference = 'Continue'

    Measure-Runs '--version' $Engine @('--version')
    foreach ($command in @('check', 'status', 'diff', 'preview', 'statusline', 'doctor')) {
        Measure-Runs $command $Engine @($command)
    }
    Measure-Runs 'git fetch' 'git' @('fetch', '-q', 'origin', 'master')
} finally {
    Set-Location -LiteralPath $savedLocation
    $env:USERPROFILE = $savedProfile
    $env:HOME = $savedHome
    $env:LOCALAPPDATA = $savedLocalAppData
    $env:APPDATA = $savedAppData
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
