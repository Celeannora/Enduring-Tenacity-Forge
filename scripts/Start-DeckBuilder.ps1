param([ValidateRange(1,65535)][int]$Port=5173, [switch]$NoBrowser)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot
$url='http://localhost:'+ $Port
$script:server=$null
$script:borrowed=$false
$script:borrowedProcessId=0
$script:ready=$false
$script:phase='Idle'
$script:sessionLost=$false
$script:appClosed=$false

try {
    Import-Module (Join-Path $PSScriptRoot 'DeckBuilderLauncher.psm1') -Force
} catch {
    Write-Host ('STATUS: Launcher files could not be loaded: '+$_.Exception.Message) -ForegroundColor Red
    exit 1
}

# Opened directly (for example from an old shortcut) before setup has run: hand off to the
# one-shot setup, which installs Node.js, the app packages and the Forge engine, then
# comes back here with ETF_SETUP_ACTIVE set.
if (-not $env:ETF_SETUP_ACTIVE) {
    $preflight=Get-LauncherEnvironment $projectRoot
    if ($preflight.Kind -in @('Node','Dependencies')) {
        $setup=Join-Path $PSScriptRoot 'Setup-EnduringTenacity.ps1'
        Write-Host 'First-time setup is needed. Running it now (this window stays open).' -ForegroundColor Cyan
        $setupArgs=@{ Port=$Port }
        if ($NoBrowser) { $setupArgs.NoBrowser=$true }
        & $setup @setupArgs
        exit $LASTEXITCODE
    }
}

$created=$false
$mutex=[Threading.Mutex]::new($true,('Local\MTGDeckBuilderLauncher-'+$Port),[ref]$created)
if (-not $created) {
    Write-Host ('STATUS: Another launcher is already managing '+$url+'. Use that terminal window.')
    $mutex.Dispose()
    exit 0
}

function Write-Status([string]$Message,[ConsoleColor]$Color=[ConsoleColor]::Gray) {
    Write-Host ('STATUS: '+$Message) -ForegroundColor $Color
}

# Bring the launcher console back to the foreground after the browser opens.
# SetForegroundWindow alone is silently refused by Windows' foreground lock once
# another app has focus, so join the foreground thread's input queue first and
# retry until the console actually owns the foreground (the browser can raise
# itself after Start-Process returns).
#
# The calling thread must share an input queue with the foreground thread for
# SetForegroundWindow to be allowed, and the console window itself is owned by
# a different thread (cmd.exe / the PowerShell host) than the runspace running
# this script. Attach BOTH threads to the foreground thread before raising the
# console, or the call is silently refused. AllowSetForegroundWindow
# additionally grants this process a short foreground window after the browser
# takes focus.
function Restore-ConsoleFocus {
    if (-not [type]::GetType('ETF.LauncherFocus')) {
        Add-Type -Namespace 'ETF' -Name 'LauncherFocus' -MemberDefinition @"
            [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
            [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
            [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
            [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
            [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
            [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(uint dwProcessId);
            public static bool FocusConsole() {
                IntPtr hwnd = GetConsoleWindow();
                if (hwnd == IntPtr.Zero) return false;
                uint dummy;
                uint consoleThread = GetWindowThreadProcessId(hwnd, out dummy);
                uint current = GetCurrentThreadId();
                uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out dummy);
                if (fgThread != 0 && fgThread != consoleThread && fgThread != current) {
                    AttachThreadInput(current, fgThread, true);
                    AttachThreadInput(fgThread, current, true);
                    if (consoleThread != current) {
                        AttachThreadInput(consoleThread, fgThread, true);
                        AttachThreadInput(fgThread, consoleThread, true);
                    }
                    BringWindowToTop(hwnd);
                    SetForegroundWindow(hwnd);
                    if (consoleThread != current) {
                        AttachThreadInput(consoleThread, fgThread, false);
                        AttachThreadInput(fgThread, consoleThread, false);
                    }
                    AttachThreadInput(current, fgThread, false);
                    AttachThreadInput(fgThread, current, false);
                } else {
                    BringWindowToTop(hwnd);
                    SetForegroundWindow(hwnd);
                }
                return GetForegroundWindow() == hwnd;
            }
"@ -ErrorAction Stop
    }
    try { [void][ETF.LauncherFocus]::AllowSetForegroundWindow([uint32]$PID) } catch { }
    $deadline=[Diagnostics.Stopwatch]::StartNew()
    while (-not [ETF.LauncherFocus]::FocusConsole()) {
        if ($deadline.ElapsedMilliseconds -ge 3000) { return $false }
        Start-Sleep -Milliseconds 200
    }
    return $true
}

function Show-Menu {
    Write-Host ''
    Write-Host 'Commands: [O] open app  [S] stop  [R] start/restart  [L] logs  [Q] quit'
}

function Test-ActiveSessionIdentity {
    if (-not $script:ready) { return $true }
    try {
        if ($script:server) {
            $script:server.Process.Refresh()
            if ($script:server.Process.HasExited) { return $false }
            $state=Get-LauncherServer -ProjectRoot $projectRoot -Port $Port
            return ($state.Kind -eq 'Current' -and $state.ProcessId -eq $script:server.Process.Id)
        }
        if ($script:borrowed) {
            $state=Get-LauncherServer -ProjectRoot $projectRoot -Port $Port
            return ($state.Kind -eq 'Current' -and $state.ProcessId -eq $script:borrowedProcessId)
        }
    } catch { return $false }
    return $false
}

function Handle-SessionIdentityLoss {
    $script:ready=$false
    $script:phase='IdentityChanged'
    $script:sessionLost=$true
    Write-Status 'The server identity changed after startup. The app session was closed; any replacement server was left untouched.' Red
    if ($script:server) {
        try {
            $script:server.Process.Refresh()
            if (-not $script:server.Process.HasExited) {
                # This Process handle is the exact Node child launched by this terminal.
                $script:server.Process.Kill()
                $script:server.Process.WaitForExit(3000) | Out-Null
            }
        } catch { Write-Status 'The old launcher-owned process already exited.' Yellow }
        $script:server=$null
    }
    $script:borrowed=$false
    $script:borrowedProcessId=0
}

# Exit code 0 means the app was closed; 42 means the app requested an in-place restart.
function Test-AppClosed {
    if (-not $script:server) { return $false }
    try {
        $script:server.Process.Refresh()
        if ($script:server.Process.HasExited) {
            $exitCode=[int]$script:server.Process.ExitCode
            if ($exitCode -eq 42) {
                $script:server=$null
                $script:ready=$false
                $script:phase='Idle'
                Write-Host ''
                Write-Status 'The app requested a restart. Restarting its local server…' Cyan
                try { [void](Start-App -NoBrowserLaunch) }
                catch { Write-Status ('The app server could not be restarted: '+$_.Exception.Message) Red }
                return $false
            }
            if ($exitCode -eq 0) {
                $script:server=$null
                $script:ready=$false
                $script:phase='Idle'
                $script:appClosed=$true
                $script:sessionLost=$true
                Write-Host ''
                Write-Status 'The app was closed in the browser. Shutting down the server and the Forge engine.' Green
                return $true
            }
        }
    } catch { }
    return $false
}

function Read-LauncherCommand {
    if ([Console]::IsInputRedirected) {
        $line=Read-Host 'Command'
        if (Test-AppClosed) { return $null }
        if (-not (Test-ActiveSessionIdentity)) {
            Handle-SessionIdentityLoss
            return $null
        }
        return $line
    }
    Write-Host 'Command (press O/S/R/L/Q): ' -NoNewline
    # Key polling must not wait on the expensive WMI identity check: poll keys
    # every 250 ms, run the cheap process-exit check every 1.5 s, and only
    # re-verify the session identity (Get-NetTCPConnection + Get-CimInstance)
    # every 5 s so a slow WMI scan cannot freeze the prompt.
    $clock=[Diagnostics.Stopwatch]::StartNew()
    $identityClock=[Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        if ($clock.ElapsedMilliseconds -ge 1500) {
            $clock.Restart()
            if (Test-AppClosed) { return $null }
        }
        if ($identityClock.ElapsedMilliseconds -ge 5000) {
            $identityClock.Restart()
            if (-not (Test-ActiveSessionIdentity)) {
                Handle-SessionIdentityLoss
                return $null
            }
        }
        try {
            if ([Console]::KeyAvailable) {
                $key=[Console]::ReadKey($true)
                if ($key.KeyChar -eq "`r" -or $key.KeyChar -eq "`n" -or [char]::IsControl($key.KeyChar)) { continue }
                Write-Host $key.KeyChar
                return [string]$key.KeyChar
            }
        } catch {
            # Ctrl+C must stop the launcher, not be mistaken for a broken
            # console. Let cancellation propagate to the outer finally, which
            # stops the owned server.
            if ($_.Exception -is [System.Management.Automation.PipelineStoppedException] -or
                $_.Exception -is [System.OperationCanceledException]) { throw }
            # Some consoles refuse key polling; fall back to line input.
            $line=Read-Host 'Command'
            if (Test-AppClosed) { return $null }
            if (-not (Test-ActiveSessionIdentity)) { Handle-SessionIdentityLoss; return $null }
            return $line
        }
        Start-Sleep -Milliseconds 250
    }
}

function Open-App {
    if ($script:ready -and -not (Test-ActiveSessionIdentity)) {
        Handle-SessionIdentityLoss
        return
    }
    if (-not $script:ready) {
        Write-Status 'The app is not ready. Use [R] to start it first.' Yellow
        return
    }
    if ($NoBrowser) {
        Write-Status 'Browser opening suppressed (-NoBrowser).' Cyan
        return
    }
    try {
        Start-Process $url
        # Opening the browser steals keyboard focus, which made the prompt look
        # dead (keys went to the browser). Let it raise, then take focus back.
        Start-Sleep -Milliseconds 800
        $focused=$false
        try { $focused=[bool](Restore-ConsoleFocus) } catch { }
        if (-not $focused) {
            Write-Status 'Browser opened. Click this terminal window, then press O/S/R/L/Q (or close this window to stop).' Yellow
        }
        if (-not (Test-ActiveSessionIdentity)) {
            Handle-SessionIdentityLoss
            return
        }
        Write-Status ('Opened '+$url) Green
    } catch {
        Write-Status ('Could not open the browser: '+$_.Exception.Message) Red
    }
}

function Show-LauncherLogs {
    if (-not $script:server) {
        if ($script:borrowed) {
            Write-Status 'This is a borrowed session; its owner controls its startup logs.' Yellow
        } else {
            Write-Status 'No launcher-owned server log is available yet.' Yellow
        }
        return
    }
    $path=$script:server.LogPath
    Write-Status ('Logs: '+$path) Cyan
    if (Test-Path $path -PathType Leaf) {
        Get-Content -Path $path -Tail 20 | ForEach-Object { Write-Host $_ }
    } else {
        Write-Host 'No error output has been written.'
    }
}

function Start-App {
    param([switch]$NoBrowserLaunch)
    $script:ready=$false
    $script:phase='Starting'
    $environment=Get-LauncherEnvironment $projectRoot
    if (-not $environment.Ready) {
        $script:phase='Error'
        if ($environment.Kind -eq 'Dependencies') {
            Write-Status 'App packages are missing. Press Q, then double-click Start Enduring Tenacity.cmd to install them automatically.' Red
        } elseif ($environment.Kind -eq 'Node') {
            Write-Status 'Node.js was not found. Press Q, then double-click Start Enduring Tenacity.cmd to install everything automatically.' Red
        } else {
            Write-Status $environment.Message Red
        }
        return $false
    }

    $state=Get-LauncherServer $projectRoot $Port
    if ($state.Kind -eq 'Legacy') {
        $legacyProcessId=[int]$state.ProcessId
        $legacyKind=[string]$state.Kind
        Write-Status ('An older ZIP copy is using '+$url+' (PID '+$legacyProcessId+').') Yellow
        Write-Host 'Switching will stop only that exact legacy process. Browser data at this address is unchanged.'
        $answer=Read-Host 'Type YES to stop the pinned legacy process and start this checkout'
        if ($answer -cne 'YES') {
            $script:phase='Idle'
            Write-Status 'Legacy server left untouched; start cancelled.' Yellow
            return $false
        }
        Stop-LauncherServer -ProjectRoot $projectRoot -Port $Port -ExpectedProcessId $legacyProcessId -ExpectedKind $legacyKind | Out-Null
        $state=Get-LauncherServer $projectRoot $Port
        if ($state.Kind -ne 'Free') {
            throw 'The confirmed legacy listener changed or another process took the address. Nothing else was stopped.'
        }
    }
    if ($state.Kind -eq 'Foreign') {
        $script:phase='Error'
        Write-Status ('Another application is using '+$url+'. Close that application or free port '+$Port+', then press [R]. Nothing was stopped.') Red
        return $false
    }

    $script:borrowed=($state.Kind -eq 'Current')
    if ($script:borrowed) {
        $script:borrowedProcessId=[int]$state.ProcessId
        Write-Status ('Borrowing the current checkout already running at '+$url+' (PID '+$state.ProcessId+'). This launcher will not stop it.') Cyan
    } else {
        $script:borrowedProcessId=0
        $script:server=Start-LauncherServer -ProjectRoot $projectRoot -Port $Port
        Write-Status ('Starting the current checkout (owned server PID '+$script:server.Process.Id+').') Cyan
    }

    $clock=[Diagnostics.Stopwatch]::StartNew()
    while ($clock.Elapsed.TotalSeconds -lt 30) {
        if ($script:server) {
            $script:server.Process.Refresh()
            if ($script:server.Process.HasExited) {
                $script:phase='Error'
                Write-Status ('The server exited before readiness. Use [L] for logs: '+$script:server.LogPath) Red
                return $false
            }
        }
        if (Test-LauncherReady -Port $Port) {
            $script:ready=$true
            $script:phase='Ready'
            Write-Host ('READY: '+$url) -ForegroundColor Green
            Write-Status 'Ready. Existing browser data at this exact localhost address is preserved.' Green
            if ($NoBrowserLaunch) {
                Write-Status 'The server restarted. This browser tab can reconnect now.' Green
            } else {
                Open-App
            }
            if ($script:sessionLost -or -not (Test-ActiveSessionIdentity)) {
                if (-not $script:sessionLost) { Handle-SessionIdentityLoss }
                return $false
            }
            return $true
        }
        Start-Sleep -Milliseconds 250
    }
    $script:phase='Error'
    if ($script:server) {
        Write-Status ('Startup timed out. Use [S] to stop this owned server, or [L] for logs: '+$script:server.LogPath) Red
    } else {
        Write-Status 'The current listener did not become ready within 30 seconds. It remains borrowed and will not be stopped.' Red
    }
    return $false
}

function Stop-App {
    if ($script:borrowed) {
        Write-Status 'This server belongs to another launcher. It remains running; this launcher will not stop borrowed sessions.' Yellow
        return
    }
    if (-not $script:server) {
        $script:ready=$false
        $script:phase='Idle'
        Write-Status 'No launcher-owned server is running.' Yellow
        return
    }
    $expectedProcessId=[int]$script:server.Process.Id
    Stop-LauncherServer -ProjectRoot $projectRoot -Port $Port -ExpectedProcessId $expectedProcessId -ExpectedKind Current | Out-Null
    $script:server=$null
    $script:ready=$false
    $script:phase='Idle'
    Write-Status 'Stopped the launcher-owned server. The port is free.' Green
}

function Restart-App {
    if ($script:borrowed) {
        Write-Status 'Cannot restart a borrowed session. Its owner must stop it; this launcher will not terminate it.' Yellow
        return
    }
    if ($script:server) {
        Stop-App
    }
    [void](Start-App)
}

Write-Host 'MTG Deck Builder - terminal launcher' -ForegroundColor Cyan
Write-Host ('Application: '+$projectRoot)
Write-Host ('Address:     '+$url+' (same browser origin and IndexedDB)')
Write-Host 'Keep this terminal open while using the app. Closing every app tab, or this window, stops the server and the Forge engine.'

try {
    try { [void](Start-App) } catch { $script:phase='Error';Write-Status $_.Exception.Message Red }
    while (-not $script:sessionLost) {
        Show-Menu
        $choice=Read-LauncherCommand
        if ($null -eq $choice) { break }
        if ($script:sessionLost) { break }
        switch ($choice.Trim().ToUpperInvariant()) {
            'O' { Open-App }
            'S' { try { Stop-App } catch { Write-Status $_.Exception.Message Red } }
            'R' { try { Restart-App } catch { Write-Status $_.Exception.Message Red } }
            'L' { Show-LauncherLogs }
            'Q' { break }
            '' { }
            default { Write-Status 'Use O, S, R, L, or Q.' Yellow }
        }
        if ($choice.Trim().ToUpperInvariant() -eq 'Q') { break }
    }
} finally {
    if ($script:server) {
        try {
            $expectedProcessId=[int]$script:server.Process.Id
            Stop-LauncherServer -ProjectRoot $projectRoot -Port $Port -ExpectedProcessId $expectedProcessId -ExpectedKind Current | Out-Null
            Write-Status 'Stopped the launcher-owned server on exit.' Green
        } catch {
            Write-Status ('Could not safely stop the owned server: '+$_.Exception.Message) Red
        }
        $script:server=$null
    }
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
