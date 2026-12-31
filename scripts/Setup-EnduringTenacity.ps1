<#
  Enduring-Tenacity-Forge one-shot setup and launch.

  Double-click "Start Enduring Tenacity.cmd" in the project folder. On first run this
  downloads everything the app needs into .runtime\ (about 650 MB, checked
  against pinned SHA-256 hashes), installs the app's packages, starts the
  bundled Forge engine, and opens the deck builder. Later runs skip finished
  steps and start in seconds.

  Nothing is installed system-wide and no administrator rights are needed.
  Delete the .runtime folder to remove the downloads.
#>
param(
    [ValidateRange(1,65535)][int]$Port = 5173,
    [ValidateRange(1,65535)][int]$EnginePort = 17280,
    [switch]$NoBrowser,
    # Prepare everything and start the engine, but do not hand off to the app launcher (used by tests).
    [switch]$SetupOnly,
    [switch]$NoEngine
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

$projectRoot = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $projectRoot '.runtime'
$downloads = Join-Path $runtime 'downloads'
$logs = Join-Path $runtime 'logs'
$onWindows = -not ((Get-Variable IsLinux -ValueOnly -ErrorAction SilentlyContinue) -or (Get-Variable IsMacOS -ValueOnly -ErrorAction SilentlyContinue))

# ── pinned downloads ────────────────────────────────────────────────────────
$ForgeVersion = '2.0.16'
$Assets = @{
    node = if ($onWindows) { @{
        Url = 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip'
        Sha256 = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'
        File = 'node-v24.22.3-win-x64.zip'; Version = 'v24.22.3' } } else { @{
        Url = 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-linux-x64.tar.xz'
        Sha256 = '4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb'
        File = 'node-v24.22.3-linux-x64.tar.xz'; Version = 'v24.22.3' } }
    jre = if ($onWindows) { @{
        Url = 'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jre_x64_windows_hotspot_17.0.21.1_2.zip'
        Sha256 = '739d8f2fd286dc2736d55cc8c9260980baefd275ad48cda242335bb0f08e0795'
        File = 'OpenJDK17U-jre_x64_windows_hotspot_17.0.21.1_2.zip'; Version = '17.0.21.1+2' } } else { @{
        Url = 'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jre_x64_linux_hotspot_17.0.21.1_2.tar.gz'
        Sha256 = '5a092a0bc21de4c3d855480edd7945be9cfe157b38cdb84dac280511893bb009'
        File = 'OpenJDK17U-jre_x64_linux_hotspot_17.0.21.1_2.tar.gz'; Version = '17.0.21.1+2' } }
    forge = @{
        Url = "https://github.com/Card-Forge/forge/releases/download/forge-$ForgeVersion/forge-installer-$ForgeVersion.tar.bz2"
        Sha256 = 'feb1338c2f4a8c62e9289b6270caa7fcc38f2441d5ec4d7cff237c2c1a3b15d0'
        File = "forge-installer-$ForgeVersion.tar.bz2"; Version = $ForgeVersion }
    compress = @{
        Url = 'https://repo1.maven.org/maven2/org/apache/commons/commons-compress/1.24.0/commons-compress-1.24.0.jar'
        Sha256 = 'fbf2c5d275e513c08f4e4fb539726dbf3ac2142af956ba93efb983244f0c36bd'
        File = 'commons-compress-1.24.0.jar'; Version = '1.24.0' }
}

function Write-Step([string]$Message) { Write-Host ''; Write-Host ('== ' + $Message) -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host ('   ' + $Message) -ForegroundColor Green }
function Write-Note([string]$Message) { Write-Host ('   ' + $Message) }
function Fail([string]$Message) { throw [System.InvalidOperationException]::new($Message) }

function Get-Sha256([string]$Path) { (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant() }

function Test-Marker([string]$Name, [string]$Version) {
    $m = Join-Path $runtime ($Name + '.ok')
    return (Test-Path -LiteralPath $m -PathType Leaf) -and ((Get-Content -LiteralPath $m -Raw).Trim() -eq $Version)
}
function Set-Marker([string]$Name, [string]$Version) { Set-Content -LiteralPath (Join-Path $runtime ($Name + '.ok')) -Value $Version -Encoding ASCII }

function Save-Download([hashtable]$Asset) {
    $dest = Join-Path $downloads $Asset.File
    if ((Test-Path -LiteralPath $dest -PathType Leaf) -and ((Get-Sha256 $dest) -eq $Asset.Sha256)) {
        Write-Note ('Already downloaded: ' + $Asset.File)
        return $dest
    }
    $part = $dest + '.part'
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Write-Note ('Downloading ' + $Asset.File + $(if ($attempt -gt 1) { ' (attempt ' + $attempt + ')' } else { '' }))
            Invoke-Download $Asset.Url $part
            $actual = Get-Sha256 $part
            if ($actual -ne $Asset.Sha256) { Remove-Item -LiteralPath $part -Force; Fail ('Checksum mismatch for ' + $Asset.File + ' (got ' + $actual + ').') }
            Move-Item -LiteralPath $part -Destination $dest -Force
            Write-Ok ('Verified ' + $Asset.File)
            return $dest
        } catch {
            if ($attempt -eq 3) { Fail ('Could not download ' + $Asset.Url + ': ' + $_.Exception.Message) }
            Start-Sleep -Seconds (2 * $attempt)
        }
    }
}

# Streams to disk with a light progress line (Invoke-WebRequest is very slow on Windows PowerShell 5.1).
function Invoke-Download([string]$Url, [string]$OutFile) {
    Add-Type -AssemblyName System.Net.Http
    $client = [System.Net.Http.HttpClient]::new()
    $client.Timeout = [TimeSpan]::FromMinutes(60)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd('Enduring-Tenacity-Forge-setup/1.0')
    $response = $null; $in = $null; $out = $null
    try {
        $response = $client.GetAsync($Url, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        if (-not $response.IsSuccessStatusCode) { Fail ('HTTP ' + [int]$response.StatusCode) }
        $total = $response.Content.Headers.ContentLength
        $in = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $out = [IO.File]::Create($OutFile)
        $buffer = New-Object byte[] (1MB)
        $done = [long]0; $lastShown = -1
        while (($n = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $out.Write($buffer, 0, $n); $done += $n
            if ($total -and $total -gt 20MB) {
                $pct = [int](100 * $done / $total)
                if ($pct -ge $lastShown + 10) { $lastShown = $pct - ($pct % 10); Write-Host ('   {0,3}%  {1:N0} of {2:N0} MB' -f $pct, ($done / 1MB), ($total / 1MB)) }
            }
        }
    } finally {
        if ($out) { $out.Dispose() }; if ($in) { $in.Dispose() }; if ($response) { $response.Dispose() }; $client.Dispose()
    }
}

# Unpack an archive whose single top-level folder becomes $Target.
function Expand-Single([string]$Archive, [string]$Target) {
    $tmp = $Target + '.unpack'
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
    New-Item -ItemType Directory -Path $tmp | Out-Null
    if ($Archive.EndsWith('.zip')) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($Archive, $tmp)
    } else {
        $flag = if ($Archive.EndsWith('.xz')) { '-xJf' } else { '-xzf' }
        & tar $flag $Archive -C $tmp
        if ($LASTEXITCODE -ne 0) { Fail ('tar could not unpack ' + $Archive) }
    }
    $inner = @(Get-ChildItem -LiteralPath $tmp -Directory)
    if ($inner.Count -ne 1) { Fail ('Unexpected layout in ' + $Archive) }
    if (Test-Path -LiteralPath $Target) { Remove-Item -LiteralPath $Target -Recurse -Force }
    Move-Item -LiteralPath $inner[0].FullName -Destination $Target
    Remove-Item -LiteralPath $tmp -Recurse -Force
}

function Get-NodeExe { if ($onWindows) { Join-Path $runtime 'node\node.exe' } else { Join-Path $runtime 'node/bin/node' } }
function Get-NpmCli { if ($onWindows) { Join-Path $runtime 'node\node_modules\npm\bin\npm-cli.js' } else { Join-Path $runtime 'node/lib/node_modules/npm/bin/npm-cli.js' } }
function Get-JavaExe { if ($onWindows) { Join-Path $runtime 'jre\bin\java.exe' } else { Join-Path $runtime 'jre/bin/java' } }
function Get-ForgeDir { Join-Path $runtime 'forge' }
function Get-BridgeJar { Join-Path $projectRoot 'bridges/forge-bridge/dist/forge-bridge.jar' }
function Get-ForgeJar { Join-Path (Get-ForgeDir) ('forge-gui-desktop-' + $ForgeVersion + '-jar-with-dependencies.jar') }

function Install-Node {
    Write-Step 'Node.js runtime'
    if ((Test-Marker 'node' $Assets.node.Version) -and (Test-Path -LiteralPath (Get-NodeExe))) { Write-Ok ('Ready (' + $Assets.node.Version + ')'); return }
    $archive = Save-Download $Assets.node
    Expand-Single $archive (Join-Path $runtime 'node')
    Set-Marker 'node' $Assets.node.Version
    Write-Ok ('Installed Node.js ' + $Assets.node.Version)
}

function Install-Jre {
    Write-Step 'Java runtime (for the Forge engine)'
    if ((Test-Marker 'jre' $Assets.jre.Version) -and (Test-Path -LiteralPath (Get-JavaExe))) { Write-Ok ('Ready (' + $Assets.jre.Version + ')'); return }
    $archive = Save-Download $Assets.jre
    Expand-Single $archive (Join-Path $runtime 'jre')
    Set-Marker 'jre' $Assets.jre.Version
    Write-Ok ('Installed Temurin JRE ' + $Assets.jre.Version)
}

function Install-Forge {
    Write-Step ('Forge ' + $ForgeVersion + ' rules engine')
    if ((Test-Marker 'forge' $ForgeVersion) -and (Test-Path -LiteralPath (Get-ForgeJar))) { Write-Ok 'Ready'; return }
    $compress = Save-Download $Assets.compress
    $archive = Save-Download $Assets.forge
    $target = Get-ForgeDir
    $tmp = $target + '.unpack'
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
    Write-Note 'Unpacking Forge (about 22,000 files; this takes a minute or two)...'
    $sep = [IO.Path]::PathSeparator
    # Windows file names are Unicode already; elsewhere Java needs a UTF-8 locale for names like "clavileño.dck".
    if (-not $onWindows -and -not $env:LC_ALL) { $env:LC_ALL = 'C.UTF-8' }
    & (Get-JavaExe) '-Dfile.encoding=UTF-8' '-Dsun.jnu.encoding=UTF-8' -cp ($compress + $sep + (Get-BridgeJar)) etf.bridge.Extract $archive $tmp
    if ($LASTEXITCODE -ne 0) { Fail 'Unpacking Forge failed.' }
    if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
    Move-Item -LiteralPath $tmp -Destination $target
    if (-not (Test-Path -LiteralPath (Get-ForgeJar))) { Fail 'The Forge archive did not contain the expected program file.' }
    Set-Marker 'forge' $ForgeVersion
    Write-Ok ('Installed Forge ' + $ForgeVersion)
}

function Install-ForgeAiHints {
    # Forge's AI only gives permanents away for card scripts that carry the right
    # markers. Add the missing ones so give-away decks are played properly.
    $tool = Join-Path $projectRoot 'scripts/forge-ai-hints.ts'
    $rules = Join-Path $projectRoot 'src/lib/engine/forgeAiHints.ts'
    $tsx = Join-Path $projectRoot 'node_modules/tsx/dist/cli.mjs'
    if (-not ((Test-Path -LiteralPath $tool) -and (Test-Path -LiteralPath $rules) -and (Test-Path -LiteralPath $tsx))) { return }
    $version = $ForgeVersion + '-' + (Get-Sha256 $rules)
    if (Test-Marker 'forge-ai-hints' $version) { return }
    # Hints are optional: a failing tool must never stop the engine from starting.
    # (Under $ErrorActionPreference='Stop', native stderr becomes a terminating
    # error in Windows PowerShell 5.1, so guard the call explicitly.)
    $hintsOk = $false
    try {
        & (Get-NodeExe) $tsx $tool (Get-ForgeDir) 2>$null | Out-Null
        $hintsOk = ($LASTEXITCODE -eq 0)
    } catch { $hintsOk = $false }
    if ($hintsOk) { Set-Marker 'forge-ai-hints' $version; Write-Ok 'Forge AI hints applied' }
    else { Write-Note 'Forge AI hints could not be applied; playtesting still works without them.' }
}

function Install-AppPackages {
    Write-Step 'App packages'
    $lock = Join-Path $projectRoot 'package-lock.json'
    $lockHash = Get-Sha256 $lock
    $vite = Join-Path $projectRoot 'node_modules/vite/bin/vite.js'
    if ((Test-Marker 'npm' $lockHash) -and (Test-Path -LiteralPath $vite)) { Write-Ok 'Ready'; return }
    Write-Note 'Installing packages with npm ci (first run only)...'
    $env:npm_config_update_notifier = 'false'
    $env:npm_config_fund = 'false'
    $env:npm_config_audit = 'false'
    # Put the bundled node first on PATH so npm's child processes use it.
    $env:PATH = (Split-Path -Parent (Get-NodeExe)) + [IO.Path]::PathSeparator + $env:PATH
    Push-Location $projectRoot
    try {
        & (Get-NodeExe) (Get-NpmCli) ci --ignore-scripts --no-audit --no-fund --loglevel=error
        if ($LASTEXITCODE -ne 0) { Fail 'npm ci failed. Check your internet connection and run Start Enduring Tenacity again.' }
    } finally { Pop-Location }
    Set-Marker 'npm' $lockHash
    Write-Ok 'Installed'
}

function Test-AppBuildFresh {
    # Same rule as Test-LauncherBuildFresh in DeckBuilderLauncher.psm1: dist/index.html newer than every build input.
    $index = Join-Path $projectRoot 'dist/index.html'
    if (-not (Test-Path -LiteralPath $index -PathType Leaf)) { return $false }
    $built = (Get-Item -LiteralPath $index).LastWriteTimeUtc
    $files = @('index.html','package-lock.json','vite.config.ts','tailwind.config.ts','tailwind.config.js','postcss.config.js') | ForEach-Object { Join-Path $projectRoot $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | ForEach-Object { Get-Item -LiteralPath $_ }
    $trees = @('src','public') | ForEach-Object { Join-Path $projectRoot $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Container } | ForEach-Object { Get-ChildItem -LiteralPath $_ -Recurse -File -ErrorAction SilentlyContinue }
    foreach ($f in @($files) + @($trees)) { if ($f -and $f.LastWriteTimeUtc -gt $built) { return $false } }
    return $true
}

function Build-App {
    # The launcher serves the built app (about 1 s to open) instead of the dev server (5 s or more).
    Write-Step 'App build'
    if (Test-AppBuildFresh) { Write-Ok 'Up to date'; return }
    Write-Note 'Building the app for a fast start (about a minute, only after updates)...'
    Push-Location $projectRoot
    try {
        & (Get-NodeExe) (Join-Path $projectRoot 'node_modules/vite/bin/vite.js') build --logLevel error
        if ($LASTEXITCODE -ne 0) {
            Write-Host '   The build failed; the app will start with the slower development server instead.' -ForegroundColor Yellow
            return
        }
    } finally { Pop-Location }
    Write-Ok 'Built'
}

function Get-EngineSession {
    try {
        $r = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $EnginePort + '/v1/session') -TimeoutSec 2 -UseBasicParsing
        if ($r.engine -eq 'forge') { return $r }
    } catch { }
    return $null
}

function Start-Engine {
    Write-Step 'Starting the Forge engine'
    $existing = Get-EngineSession
    if ($existing) { Write-Ok ('Already running on port ' + $EnginePort + ' (' + $existing.state + ').'); return $null }
    New-Item -ItemType Directory -Path $logs -Force | Out-Null
    $heap = '-Xmx3g'
    try {
        if ($onWindows) {
            $ram = (Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory
            if ($ram -lt 7GB) { $heap = '-Xmx2g' }
        }
    } catch { }
    $sep = [IO.Path]::PathSeparator
    $cp = (Get-ForgeJar) + $sep + (Get-BridgeJar)
    $sessionFile = Join-Path $runtime 'engine-session.json'
    $argList = @($heap, '-Djava.awt.headless=true', '-Dfile.encoding=UTF-8', '-cp', ('"' + $cp + '"'), 'etf.bridge.Main',
        '--port', [string]$EnginePort,
        '--allow-origin', ('http://localhost:' + $Port), '--allow-origin', ('http://127.0.0.1:' + $Port),
        '--session-file', ('"' + $sessionFile + '"'), '--parent-pid', [string]$PID)
    $out = Join-Path $logs 'forge-bridge.out.log'
    $err = Join-Path $logs 'forge-bridge.err.log'
    $startArgs = @{ FilePath = (Get-JavaExe); ArgumentList = $argList; WorkingDirectory = (Get-ForgeDir);
        RedirectStandardOutput = $out; RedirectStandardError = $err; PassThru = $true }
    if ($onWindows) { $startArgs.WindowStyle = 'Hidden' }
    $p = Start-Process @startArgs
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($clock.Elapsed.TotalSeconds -lt 20) {
        if ($p.HasExited) { Fail ('The Forge engine stopped while starting. See ' + $err) }
        if (Get-EngineSession) { break }
        Start-Sleep -Milliseconds 300
    }
    Write-Ok ('Engine started (PID ' + $p.Id + '). It finishes loading cards in the background; the app shows when it is ready.')
    return $p
}

function Stop-Engine($Process) {
    if (-not $Process) { return }
    try {
        $Process.Refresh()
        if (-not $Process.HasExited) { $Process.Kill(); $Process.WaitForExit(5000) | Out-Null; Write-Host 'Stopped the Forge engine.' }
    } catch { }
}

# ── main ────────────────────────────────────────────────────────────────────
Write-Host 'Enduring-Tenacity-Forge setup' -ForegroundColor Cyan
Write-Host ('Folder: ' + $projectRoot)
if ($onWindows -and -not [Environment]::Is64BitOperatingSystem) { Fail 'A 64-bit version of Windows is required.' }
if (-not (Test-Path -LiteralPath (Get-BridgeJar))) { Fail 'bridges\forge-bridge\dist\forge-bridge.jar is missing. Download the complete project folder again.' }
New-Item -ItemType Directory -Path $downloads -Force | Out-Null

$engine = $null
try {
    try {
        $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($runtime))
        if ($drive.AvailableFreeSpace -lt 2GB -and -not (Test-Marker 'forge' $ForgeVersion)) {
            Fail ('At least 2 GB of free disk space is needed on ' + $drive.Name + '.')
        }
    } catch [System.InvalidOperationException] { throw } catch { }

    Install-Node
    Install-AppPackages
    Build-App
    if (-not $NoEngine) {
        try {
            Install-Jre
            Install-Forge
            Install-ForgeAiHints
            $engine = Start-Engine
        } catch {
            Write-Host ('   The Forge engine could not be prepared: ' + $_.Exception.Message) -ForegroundColor Yellow
            Write-Host '   The deck builder still works; simulated playtesting stays off until the next successful setup.' -ForegroundColor Yellow
        }
    }

    Write-Step 'Setup complete'
    if ($SetupOnly) { Write-Ok 'Setup-only mode: not starting the app.'; return }
    if (-not $onWindows) {
        Write-Note ('Open http://localhost:' + $Port + ' once the server below is ready. Closing every app tab or pressing Ctrl+C stops it.')
        $env:ETF_AUTO_EXIT = '1'
        $env:ETF_PARENT_PID = [string]$PID
        $viteArgs = @($projectRoot, '--host', 'localhost', '--port', $Port, '--strictPort')
        if (Test-AppBuildFresh) { $viteArgs = @('preview') + $viteArgs }
        & (Get-NodeExe) (Join-Path $projectRoot 'node_modules/vite/bin/vite.js') @viteArgs
        return
    }
    $launcherArgs = @{ Port = $Port }
    if ($NoBrowser) { $launcherArgs.NoBrowser = $true }
    $env:ETF_SETUP_ACTIVE = '1'
    & (Join-Path $PSScriptRoot 'Start-DeckBuilder.ps1') @launcherArgs
} finally {
    if (-not $SetupOnly) { Stop-Engine $engine }
}
