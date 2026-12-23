<#
.SYNOPSIS
    Install SyncSettings on Windows: install the mksync program (or, with
    SYNCSETTINGS_RUNTIME, clone the program repo and use its launcher), then
    run setup in the current folder.
.DESCRIPTION
    Runs as
    powershell -NoProfile -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.ps1 | iex"
    so the whole script is one function, Install-SyncSettings, and its last
    line calls it: a cut-off download defines nothing and runs nothing.

    Under iex the script never calls `exit` (that would close the user's
    window); every failure is thrown and caught once at the top, which prints
    `ERROR: ...` and returns 1. When the script runs as a file (-File), the
    last line exits with the code Install-SyncSettings returns.

    Settings come from the environment, not parameters, since iex cannot pass
    any: SYNCSETTINGS_REPO_URL, SYNCSETTINGS_DIR, SYNCSETTINGS_REF,
    SYNCSETTINGS_BIN, SYNCSETTINGS_YES, SYNCSETTINGS_NO_SETUP,
    SYNCSETTINGS_RELEASE_URL, SYNCSETTINGS_RUNTIME and SYNC_ARCH (which
    overrides PROCESSOR_ARCHITECTURE).
#>

function Install-SyncSettings {
    $ErrorActionPreference = 'Stop'

    # A setting from the environment, or its default when unset or empty.
    function Get-Setting {
        param([string]$Name, [string]$Default)
        $value = [Environment]::GetEnvironmentVariable($Name)
        if ([string]::IsNullOrEmpty($value)) {
            return $Default
        }
        return $value
    }

    # The command for a tool, or $null when it is not installed.
    function Get-ToolCommand {
        param([string]$Name)
        return Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    }

    # Run git without letting stderr throw; returns its exit code.
    function Invoke-Git {
        param([string[]]$Arguments)
        $ErrorActionPreference = 'Continue'
        & git @Arguments 2>$null | Out-Null
        return $LASTEXITCODE
    }

    # Run one winget install, discarding its (large) output.
    function Invoke-WingetInstall {
        param([string]$Id)
        $ErrorActionPreference = 'Continue'
        & winget install --id $Id -e --source winget --accept-package-agreements --accept-source-agreements *> $null
    }

    # True when the folder is a git clone with an origin remote.
    function Test-IsCloneWithOrigin {
        param([string]$Dir)
        if (-not (Test-Path -LiteralPath $Dir)) {
            return $false
        }
        if ((Invoke-Git @('-C', $Dir, 'rev-parse', '--show-toplevel')) -ne 0) {
            return $false
        }
        return ((Invoke-Git @('-C', $Dir, 'remote', 'get-url', 'origin')) -eq 0)
    }

    # True when the folder exists and holds at least one entry.
    function Test-DirNonEmpty {
        param([string]$Dir)
        if (-not (Test-Path -LiteralPath $Dir)) {
            return $false
        }
        return (@(Get-ChildItem -LiteralPath $Dir -Force -ErrorAction SilentlyContinue).Count -gt 0)
    }

    # True when the folder is already an entry on the user Path.
    function Test-PathInUserPath {
        param([string]$Folder)
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        if ([string]::IsNullOrEmpty($userPath)) {
            return $false
        }
        $want = $Folder.Trim().TrimEnd('\')
        foreach ($entry in @($userPath -split ';')) {
            if (-not [string]::IsNullOrEmpty($entry) -and $entry.Trim().TrimEnd('\') -ieq $want) {
                return $true
            }
        }
        return $false
    }

    # True when the file is a launcher this installer wrote: its first two
    # lines are the marker.
    function Test-OursCmd {
        param([string]$Path)
        try {
            $lines = [IO.File]::ReadAllLines($Path)
            return ($lines.Count -ge 2 -and $lines[0].Trim() -eq '@echo off' -and
                $lines[1].Trim() -eq 'rem SyncSettings launcher')
        } catch {
            return $false
        }
    }

    # True when the file is a launcher this installer wrote: its second line
    # is the marker.
    function Test-OursSh {
        param([string]$Path)
        try {
            $lines = [IO.File]::ReadAllLines($Path)
            return ($lines.Count -ge 2 -and $lines[1] -eq '# SyncSettings launcher')
        } catch {
            return $false
        }
    }

    # True when the two files hold the same bytes.
    function Test-SameFile {
        param([string]$Path1, [string]$Path2)
        $first = Get-FileHash -LiteralPath $Path1 -Algorithm SHA256
        $second = Get-FileHash -LiteralPath $Path2 -Algorithm SHA256
        return ($first.Hash -ieq $second.Hash)
    }

    # The local path a file:// URL names, or $null for any other URL.
    function Get-FileUrlPath {
        param([string]$Url)
        if (-not $Url.StartsWith('file://', [StringComparison]::OrdinalIgnoreCase)) {
            return $null
        }
        return ([Uri]$Url).LocalPath
    }

    # The latest release tag: under file:// the <base>/latest file holds it;
    # over https it is the last part of the URL the <base>/latest redirect ends
    # at.
    function Get-ReleaseTag {
        param([string]$Base)
        $url = "$Base/latest"
        $local = Get-FileUrlPath $url
        if ($null -ne $local) {
            try {
                return ([IO.File]::ReadAllText($local)).Trim()
            } catch {
                throw "could not download $url."
            }
        }
        [Net.ServicePointManager]::SecurityProtocol =
            [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        try {
            $request = [Net.WebRequest]::Create($url)
            $response = $request.GetResponse()
            try {
                $final = $response.ResponseUri.AbsoluteUri
            } finally {
                $response.Close()
            }
        } catch {
            throw "could not download $url."
        }
        return $final.Substring($final.LastIndexOf('/') + 1)
    }

    # Download a release URL to a file, or throw with the URL that failed.
    function Get-ReleaseFile {
        param([string]$Url, [string]$OutFile)
        $local = Get-FileUrlPath $Url
        if ($null -ne $local) {
            if (-not (Test-Path -LiteralPath $local -PathType Leaf)) {
                throw "could not download $Url."
            }
            Copy-Item -LiteralPath $local -Destination $OutFile -Force
            return
        }
        try {
            Invoke-WebRequest -Uri $Url -UseBasicParsing -OutFile $OutFile
        } catch {
            throw "could not download $Url."
        }
    }

    # The digest SHA256SUMS holds for $Name, or '' when it has no line for it.
    function Get-SumFor {
        param([string]$SumsFile, [string]$Name)
        foreach ($line in [IO.File]::ReadAllLines($SumsFile)) {
            $text = $line.Trim()
            if (-not $text.EndsWith(' ' + $Name)) {
                continue
            }
            $rest = $text.Substring(0, $text.Length - $Name.Length - 1).Trim()
            return $rest.Split(' ')[0]
        }
        return ''
    }

    # The release asset for this CPU, or stops when there is no program for it.
    # SYNC_ARCH overrides PROCESSOR_ARCHITECTURE for the tests.
    function Get-ProgramAsset {
        $arch = Get-Setting 'SYNC_ARCH' $env:PROCESSOR_ARCHITECTURE
        if ($arch -eq 'AMD64') {
            return 'mksync-windows-x64.exe'
        }
        throw "no mksync program for windows $arch."
    }

    $downloadDir = $null
    try {
        # 1. This installer is for Windows, and needs PowerShell 5.1.
        if ($env:OS -ne 'Windows_NT') {
            throw 'on Linux, run the bash installer from the README.'
        }
        if ($PSVersionTable.PSVersion -lt [version]'5.1') {
            throw 'SyncSettings needs PowerShell 5.1 or newer.'
        }

        $url = Get-Setting 'SYNCSETTINGS_REPO_URL' 'https://github.com/makubexD/SyncSettings.git'
        $dir = Get-Setting 'SYNCSETTINGS_DIR' (Join-Path $env:USERPROFILE 'SyncSettings')
        $ref = Get-Setting 'SYNCSETTINGS_REF' 'master'
        $bin = Get-Setting 'SYNCSETTINGS_BIN' (Join-Path $env:LOCALAPPDATA 'mksync')
        $yes = ($env:SYNCSETTINGS_YES -eq '1')
        $noSetup = ($env:SYNCSETTINGS_NO_SETUP -eq '1')
        $runtime = Get-Setting 'SYNCSETTINGS_RUNTIME' ''
        if ($runtime -ne '' -and $runtime -ne 'bun' -and $runtime -ne 'node') {
            throw 'SYNCSETTINGS_RUNTIME must be bun or node.'
        }

        # 2. Tools: git is required; setup makes or clones the settings repo
        #    with gh, and push opens pull requests with it.
        $winget = Get-ToolCommand 'winget'
        $missing = @()
        if ($null -eq (Get-ToolCommand 'git')) {
            $missing += 'git'
        }
        if ($null -eq (Get-ToolCommand 'gh')) {
            $missing += 'gh'
        }

        if ($missing.Count -gt 0 -and $null -ne $winget) {
            $install = $yes
            if (-not $install) {
                $answer = Read-Host ('  Install ' + ($missing -join ' and ') + ' with winget? [Y/n]')
                $install = ([string]::IsNullOrEmpty($answer) -or ($answer -match '^y'))
            }
            if ($install) {
                foreach ($name in $missing) {
                    $id = 'GitHub.cli'
                    if ($name -eq 'git') {
                        $id = 'Git.Git'
                    }
                    # winget's own output is discarded, so say what is running:
                    # installing Git can take a minute or more.
                    Write-Host "  Installing $id with winget..."
                    Invoke-WingetInstall $id
                }
                $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
                $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
                $parts = @()
                if (-not [string]::IsNullOrEmpty($machinePath)) {
                    $parts += $machinePath
                }
                if (-not [string]::IsNullOrEmpty($userPath)) {
                    $parts += $userPath
                }
                $env:Path = $parts -join ';'
            }
        }

        if ($null -eq (Get-ToolCommand 'git')) {
            if ($null -ne $winget) {
                throw 'install Git, open a new window, and run this again.'
            }
            throw 'install Git from https://git-scm.com, open a new window, and run this again.'
        }

        $gh = Get-ToolCommand 'gh'
        if ($null -eq $gh) {
            Write-Host '  Note: gh is not installed; mksync setup needs it to make or clone your settings repo. Install it from https://cli.github.com.'
        }

        # 3. With a runtime only: the program repo's clone, updated or made.
        #    The program repo is public: no sign-in.
        if ($runtime -ne '') {
            if (Test-IsCloneWithOrigin $dir) {
                if ((Invoke-Git @('-C', $dir, 'pull', '--ff-only', '-q')) -ne 0) {
                    throw "could not update $dir; resolve it and run this again."
                }
                Write-Host "  Updated $dir"
            } else {
                if (Test-DirNonEmpty $dir) {
                    throw "$dir exists and isn't a SyncSettings clone; set SYNCSETTINGS_DIR."
                }
                if ((Invoke-Git @('clone', '-q', '--branch', $ref, $url, $dir)) -ne 0) {
                    throw "could not clone $url."
                }
                Write-Host "  Cloned into $dir"
            }

            if (-not (Test-Path -LiteralPath (Join-Path $dir 'mksync.cmd'))) {
                throw "$dir doesn't look like SyncSettings."
            }
        }

        # 4. The mksync program in the bin folder: the latest release's
        #    mksync.exe, or with a runtime, a shim to the clone's launcher.
        $shim = Join-Path $bin 'mksync.cmd'
        $sh = Join-Path $bin 'mksync'
        $target = Join-Path $bin 'mksync.exe'

        if ($runtime -ne '') {
            if (Test-Path -LiteralPath $target) {
                throw "$target already exists; remove it and run this again."
            }
            if ((Test-Path -LiteralPath $shim) -and -not (Test-OursCmd $shim)) {
                throw "$shim already exists; remove it and run this again."
            }
            if ((Test-Path -LiteralPath $sh) -and -not (Test-OursSh $sh)) {
                throw "$sh already exists; remove it and run this again."
            }
            $null = New-Item -ItemType Directory -Path $bin -Force
            $content = "@echo off`r`n" +
                "rem SyncSettings launcher`r`n" +
                "call `"$dir\mksync.cmd`" %*`r`n" +
                "exit /b %ERRORLEVEL%`r`n"
            [IO.File]::WriteAllText($shim, $content, [Text.Encoding]::ASCII)
            $content = "#!/bin/sh`n" +
                "# SyncSettings launcher`n" +
                "exec `"$($dir.Replace('\', '/'))/mksync`" `"`$@`"`n"
            [IO.File]::WriteAllText($sh, $content, [Text.Encoding]::ASCII)
        } else {
            $asset = Get-ProgramAsset
            $base = Get-Setting 'SYNCSETTINGS_RELEASE_URL' 'https://github.com/makubexD/SyncSettings/releases'
            $downloadDir = Join-Path ([IO.Path]::GetTempPath()) ('mksync-' + [Guid]::NewGuid().ToString('N'))
            $null = New-Item -ItemType Directory -Path $downloadDir -Force
            $tag = Get-ReleaseTag $base
            if ([string]::IsNullOrEmpty($tag)) {
                throw "could not find the latest release at $base."
            }
            Get-ReleaseFile "$base/download/$tag/$asset" (Join-Path $downloadDir $asset)
            Get-ReleaseFile "$base/download/$tag/SHA256SUMS" (Join-Path $downloadDir 'SHA256SUMS')

            $sum = Get-SumFor (Join-Path $downloadDir 'SHA256SUMS') $asset
            $hash = (Get-FileHash -LiteralPath (Join-Path $downloadDir $asset) -Algorithm SHA256).Hash
            if ([string]::IsNullOrEmpty($sum) -or $hash -ine $sum) {
                throw "$asset`: checksum does not match SHA256SUMS."
            }

            # Nothing is written to the bin folder before the checksum passes.
            if (Test-Path -LiteralPath $shim) {
                if (-not (Test-OursCmd $shim)) {
                    throw "$shim already exists; remove it and run this again."
                }
            }
            if (Test-Path -LiteralPath $sh) {
                if (-not (Test-OursSh $sh)) {
                    throw "$sh already exists; remove it and run this again."
                }
            }
            if (Test-Path -LiteralPath $shim) {
                Remove-Item -LiteralPath $shim -Force
            }
            if (Test-Path -LiteralPath $sh) {
                Remove-Item -LiteralPath $sh -Force
            }
            $write = $true
            if (Test-Path -LiteralPath $target) {
                if (Test-SameFile $target (Join-Path $downloadDir $asset)) {
                    $write = $false
                } else {
                    throw "$target already exists; remove it and run this again."
                }
            }
            if ($write) {
                $null = New-Item -ItemType Directory -Path $bin -Force
                $temp = Join-Path $bin ('.mksync-' + [Guid]::NewGuid().ToString('N') + '.tmp')
                Copy-Item -LiteralPath (Join-Path $downloadDir $asset) -Destination $temp
                Move-Item -LiteralPath $temp -Destination $target
            }
        }

        # The old default launcher from earlier installers, when it is ours and
        # not the one this bin folder has.
        $oldLauncher = Join-Path $env:LOCALAPPDATA 'SyncSettings\bin\mksync.cmd'
        if ((Test-Path -LiteralPath $oldLauncher -PathType Leaf) -and
            ($oldLauncher.TrimEnd('\') -ine $shim.TrimEnd('\')) -and
            (Test-OursCmd $oldLauncher)) {
            Remove-Item -LiteralPath $oldLauncher -Force
            Write-Host "  Removed the old launcher $oldLauncher."
        }

        # 5. The bin folder on the user Path, once.
        if (-not (Test-PathInUserPath $bin)) {
            $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
            $newUserPath = $bin
            if (-not [string]::IsNullOrEmpty($userPath)) {
                $newUserPath = $userPath.TrimEnd(';') + ';' + $bin
            }
            [Environment]::SetEnvironmentVariable('Path', $newUserPath, 'User')
            if ([string]::IsNullOrEmpty($env:Path)) {
                $env:Path = $bin
            } else {
                $env:Path = $env:Path.TrimEnd(';') + ';' + $bin
            }
            Write-Host "  Added $bin to your PATH. New windows will find mksync."
        }

        # 6. Setup, unless the caller skipped it.
        if (-not $noSetup) {
            $program = $target
            if ($runtime -ne '') {
                $program = $shim
            }
            $setupArgs = @('setup')
            if ($yes) {
                $setupArgs += '--yes'
            }
            # Setup runs on this console, with no pipe: it sees a terminal and
            # asks with its terminal layout, and nothing it prints joins this
            # function's return value. UTF-8 out, so its symbols show.
            # WaitForExit, not -Wait: Ctrl-C stops -Wait at once while setup
            # still finishes its current step, and it waits on the whole
            # process tree. Reading Handle first keeps ExitCode on 5.1.
            $savedEncoding = [Console]::OutputEncoding
            try {
                try {
                    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
                } catch {
                    Write-Verbose "console encoding left as it was: $_"
                }
                # In the current folder, so a settings repo here is used and,
                # anywhere else, setup finds this machine's or asks for one.
                $launch = @{
                    FilePath         = $program
                    ArgumentList     = $setupArgs
                    WorkingDirectory = (Get-Location -PSProvider FileSystem).ProviderPath
                    NoNewWindow      = $true
                    PassThru         = $true
                }
                # No terminal and no --yes: setup's errors are kept so the
                # no-terminal stop is told apart from any other exit 2.
                $setupErrors = ''
                $setupErrorLines = @()
                if (-not $yes -and [Console]::IsInputRedirected) {
                    $setupErrors = [IO.Path]::GetTempFileName()
                    $launch['RedirectStandardError'] = $setupErrors
                }
                $setupRun = Start-Process @launch
                $null = $setupRun.Handle
                try {
                    $setupRun.WaitForExit()
                } finally {
                    $setupRun.WaitForExit()
                }
                $setupCode = $setupRun.ExitCode
            } finally {
                if (-not [string]::IsNullOrEmpty($setupErrors) -and (Test-Path -LiteralPath $setupErrors)) {
                    $setupErrorLines = @(Get-Content -LiteralPath $setupErrors -Encoding UTF8)
                    foreach ($line in $setupErrorLines) {
                        [Console]::Error.WriteLine($line)
                    }
                    Remove-Item -LiteralPath $setupErrors -Force -ErrorAction SilentlyContinue
                }
                try {
                    [Console]::OutputEncoding = $savedEncoding
                } catch {
                    Write-Verbose "console encoding not restored: $_"
                }
            }
            # A cancel (130) is the user's choice, not a failure; setup has
            # already said what it left behind.
            if ($setupCode -eq 130) {
                Write-Host '  Setup was cancelled. Run mksync setup when ready.'
                return 130
            }
            # The no-terminal stop (stdin redirected, one of setup's two
            # lines: with a settings repo, and with none): the program is
            # installed, so the install still succeeds.
            $noTerminal = @(
                'ERROR: setup needs a terminal or --yes.',
                'ERROR: mksync setup needs a terminal, or --create-repo <name> or --clone-repo <owner/name> with --yes.'
            )
            $stoppedNoTerminal = $false
            foreach ($line in $noTerminal) {
                if ($setupErrorLines -contains $line) {
                    $stoppedNoTerminal = $true
                }
            }
            if ($setupCode -eq 2 -and $stoppedNoTerminal) {
                Write-Host '  Setup needs a terminal. Run mksync setup when ready.'
            } elseif ($setupCode -ne 0) {
                throw 'setup failed; run mksync setup to see why.'
            }
        }

        # 7. Done.
        Write-Host '  Installed. Run mksync any time.'
        return 0
    } catch {
        Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
        return 1
    } finally {
        if (-not [string]::IsNullOrEmpty($downloadDir)) {
            Remove-Item -LiteralPath $downloadDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

if ($PSCommandPath) { exit (Install-SyncSettings) } else { $null = Install-SyncSettings }
