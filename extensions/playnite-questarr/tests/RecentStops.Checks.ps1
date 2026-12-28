<#
    Scenario checks for the per-game markers the totals hold-back relies on
    (recent-stops.json and the lock-free fallback files in
    recent-stops.pending). Plain PowerShell, no Pester needed; runs outside
    Playnite against a temporary data directory and with a queue mutex of
    their own, so they never block a Playnite that is running meanwhile.

        powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\RecentStops.Checks.ps1

    Exits with 1 when a check fails. Takes about half a minute: a second
    process holds the queue lock for the lock-timeout scenarios, and two
    processes publish fallback markers concurrently.
#>
param([string] $ModulePath = (Join-Path $PSScriptRoot "..\Questarr.psm1"))

$ErrorActionPreference = "Stop"
$ModulePath = (Resolve-Path $ModulePath).Path

# The queue mutex is machine-wide. The checks, and every process they start,
# use one of their own instead of the one a running Playnite takes.
$mutexName = "Global\PlayniteQuestarrChecks-" + [Guid]::NewGuid().ToString("N")
$importIsolated = {
    param($Path, $Name)
    $module = Import-Module $Path -Force -PassThru
    & $module {
        param($Name)
        $script:ChecksMutexName = $Name
        function script:Get-QuestarrQueueMutex { New-Object System.Threading.Mutex($false, $script:ChecksMutexName) }
    } $Name
}
. $importIsolated $ModulePath $mutexName

$data = Join-Path ([System.IO.Path]::GetTempPath()) ("questarr-checks-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $data | Out-Null
$pending = Join-Path $data "recent-stops.pending"
$script:failures = 0

function Check([string] $Name, [bool] $Condition) {
    if ($Condition) { Write-Host "  ok    $Name" }
    else { Write-Host "  FAIL  $Name" -ForegroundColor Red; $script:failures++ }
}
function Reset-Data { Remove-Item -Path (Join-Path $data "*") -Recurse -Force -ErrorAction SilentlyContinue }
function Get-PendingFiles { @(Get-ChildItem -Path $pending -Filter "*.txt" -File -ErrorAction SilentlyContinue) }
function Get-TempFiles { @(Get-ChildItem -Path $pending -Filter "*.tmp" -File -ErrorAction SilentlyContinue) }
function Get-Merged { Read-QuestarrRecentStopsFile -DataDir $data }
function Get-Main { Read-QuestarrRecentStopsMainFile -DataDir $data }
function Test-InFlight($Time) { $null -ne $Time -and $Time -gt [DateTime]::UtcNow }
# Performance-counter position of a marker this run recorded at $Time.
function Get-SeqAt([DateTime] $Time) {
    $ago = ([DateTime]::UtcNow - $Time).TotalSeconds
    return [System.Diagnostics.Stopwatch]::GetTimestamp() - [long]($ago * [System.Diagnostics.Stopwatch]::Frequency)
}
function Test-Near($A, $B) { $null -ne $A -and [Math]::Abs(($A - $B).TotalSeconds) -lt 1 }

$g1 = [Guid]::NewGuid().ToString()
$g2 = [Guid]::NewGuid().ToString()
$g3 = [Guid]::NewGuid().ToString()

function Start-LockHolder {
    $job = Start-Job -ArgumentList $mutexName {
        param($name)
        $m = New-Object System.Threading.Mutex($false, $name)
        [void]$m.WaitOne()
        "held"
        Start-Sleep -Seconds 60
        $m.ReleaseMutex()
    }
    while (-not (Receive-Job $job -Keep)) { Start-Sleep -Milliseconds 200 }
    return $job
}

try {
    Write-Host "Lock free: the marker goes to the main map"
    $r = Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow.AddHours(24))
    Check "saved without fallback" ($r.Saved -and -not $r.Fallback)
    Check "no fallback file" ((Get-PendingFiles).Count -eq 0)

    Write-Host "Lock held by another process: markers go to fallback files"
    $job = Start-LockHolder
    try {
        Check "Set-QuestarrRecentStop alone gives up" (-not (Set-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow.AddHours(24))))
        $r = Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow.AddHours(24))
        Check "launch marker kept in a fallback file" ($r.Saved -and $r.Fallback)
        Check "readers see the game in flight" (Test-InFlight (Get-Merged)[$g2])
        $stop = [DateTime]::UtcNow
        $r = Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time $stop
        Check "stop time kept in a fallback file" ($r.Saved -and $r.Fallback)
        Check "fallback stop beats the main map's launch marker" (Test-Near (Get-Merged)[$g1] $stop)
        $r = Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow)
        Check "second file for the same game, the stop wins" ($r.Saved -and $r.Fallback -and -not (Test-InFlight (Get-Merged)[$g2]) -and (Get-PendingFiles).Count -eq 3)
        Check "no temp files left" ((Get-TempFiles).Count -eq 0)
    }
    finally { Stop-Job $job; Remove-Job $job -Force }

    Write-Host "Lock free again: the next locked write folds every fallback file"
    $r = Save-QuestarrRecentStop -DataDir $data -Key $g3 -Time ([DateTime]::UtcNow)
    Check "saved under the lock" ($r.Saved -and -not $r.Fallback)
    Check "fallback files removed" ((Get-PendingFiles).Count -eq 0)
    $m = Get-Main
    Check "main map holds the stop times" ($m.ContainsKey($g1) -and -not (Test-InFlight $m[$g1].Time) -and $m.ContainsKey($g2) -and -not (Test-InFlight $m[$g2].Time))

    Write-Host "Ordering: the marker recorded last wins, wherever it is stored"
    Reset-Data
    $launch = [DateTime]::UtcNow.AddMinutes(-10)
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow))
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch)
    Check "a delayed launch marker does not replace the stop" (-not (Test-InFlight (Get-Merged)[$g1]))
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch))
    Check "nor does a delayed locked write" (-not (Test-InFlight (Get-Main)[$g1].Time))
    Reset-Data
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow.AddMinutes(-5)))
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow.AddHours(24))
    Check "a new launch beats an earlier stop" (Test-InFlight (Get-Merged)[$g1])

    Write-Host "Ordering stays stable once a launch marker's value has passed (run longer than 24 h)"
    Reset-Data
    $launch = [DateTime]::UtcNow.AddHours(-24).AddMinutes(-5)
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch))
    $stop = $launch.AddHours(1)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $stop -RecordedAt $stop -Seq (Get-SeqAt $stop)
    Check "the stop still beats its launch marker from the main map" (Test-Near (Get-Merged)[$g1] $stop)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g2 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g2 -Time $stop -RecordedAt $stop -Seq (Get-SeqAt $stop)
    Check "and its launch marker from another fallback file" (Test-Near (Get-Merged)[$g2] $stop)
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g3 -Time ([DateTime]::UtcNow))
    $merged = Get-Merged
    Check "folding brings back neither launch marker" (-not (Test-InFlight $merged[$g1]) -and -not (Test-InFlight $merged[$g2]))

    Write-Host "A session close to 24 hours: the real stop still replaces the launch marker"
    Reset-Data
    $launch = [DateTime]::UtcNow.AddHours(-23).AddMinutes(-56)
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch))
    $stop = [DateTime]::UtcNow
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time $stop)
    Check "stop stored" (Test-Near (Get-Main)[$g1].Time $stop)

    Write-Host "A launch marker of this run survives a backward clock correction"
    Reset-Data
    $launch = [DateTime]::UtcNow.AddHours(-3)    # earlier than this process started
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch))
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g2 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch)
    $merged = Get-Merged
    Check "kept from the main map and from a fallback file" ((Test-InFlight $merged[$g1]) -and (Test-InFlight $merged[$g2]))

    Write-Host "Within a run, order survives a backward clock correction between launch and stop"
    Reset-Data
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow.AddHours(24)))
    $stop = [DateTime]::UtcNow.AddMinutes(-10)    # the clock went back 10 minutes
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $stop -RecordedAt $stop)
    Check "a locked stop replaces the launch marker" (Test-Near (Get-Main)[$g1].Time $stop)
    Reset-Data
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow.AddHours(24)))
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $stop -RecordedAt $stop
    Check "so does a fallback stop" (Test-Near (Get-Merged)[$g1] $stop)

    Write-Host "Three markers, clock set back in an earlier run: the listing order does not matter"
    Reset-Data
    $now = [DateTime]::UtcNow
    function New-Marker($Time, $RecordedAt, $Run, $Seq) {
        $e = New-QuestarrRecentStopEntry -Time $Time -RecordedAt $RecordedAt -Run $Run -Seq $Seq
        [PSCustomObject]@{ Key = $g1; Time = $e.Time; RecordedAt = $e.RecordedAt; Run = $e.Run; Seq = $e.Seq }
    }
    $p = New-Marker $now.AddMinutes(-5) $now.AddMinutes(-5) "earlier-run" 1       # stop before the correction
    $o = New-Marker $now.AddMinutes(-35) $now.AddMinutes(-35) "earlier-run" 2     # later stop, earlier clock time
    $l = New-Marker $now.AddMinutes(-20).AddHours(24) $now.AddMinutes(-20) (Get-QuestarrRunId) 1    # launch in this run
    $a = (Merge-QuestarrRecentStops -Map @{ $g1 = $p } -Files @($l, $o))[$g1]
    $b = (Merge-QuestarrRecentStops -Map @{ $g1 = $p } -Files @($o, $l))[$g1]
    Check "the launch of this run wins in both orders" ((Test-InFlight $a.Time) -and (Test-InFlight $b.Time))
    $s = New-Marker $now.AddMinutes(-20) $now.AddMinutes(-20) "another-run" 1
    $a = (Merge-QuestarrRecentStops -Map @{ $g1 = $p } -Files @($s, $o))[$g1]
    $b = (Merge-QuestarrRecentStops -Map @{ $g1 = $p } -Files @($o, $s))[$g1]
    Check "of three earlier stops, the latest one wins in both orders" ((Test-Near $a.Time $p.Time) -and (Test-Near $b.Time $p.Time))
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $p.Time -RecordedAt $p.RecordedAt -Run $p.Run -Seq $p.Seq)
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $l.Time -RecordedAt $l.RecordedAt)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $o.Time -RecordedAt $o.RecordedAt -Run $o.Run -Seq $o.Seq
    Check "and a launch stored before the third marker is read is kept" (Test-InFlight (Get-Merged)[$g1])

    Write-Host "A marker that only becomes readable after a fold does not end the hold early"
    foreach ($fold in "locked save", "startup cleanup") {
        Reset-Data
        [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $p.Time -RecordedAt $p.RecordedAt -Run $p.Run -Seq $p.Seq)
        Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $o.Time -RecordedAt $o.RecordedAt -Run $o.Run -Seq $o.Seq
        $handle = [System.IO.File]::Open((Get-PendingFiles)[0].FullName, 'Open', 'ReadWrite', 'None')    # unreadable for now
        try {
            Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $s.Time -RecordedAt $s.RecordedAt -Run $s.Run -Seq $s.Seq
            if ($fold -eq "locked save") { [void](Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow)) }
            else { Clear-QuestarrInFlightStops -DataDir $data }
        }
        finally { $handle.Dispose() }
        $time = (Get-Merged)[$g1]
        Check "still held after a $fold" ($null -ne $time -and $time -gt [DateTime]::UtcNow.AddMinutes(-15))
    }

    Write-Host "Every order and every split of a merge gives the same winner"
    $run = Get-QuestarrRunId
    $set = @($p, $o, $s,
        (New-Marker $now.AddMinutes(-8) $now.AddMinutes(-8) $run 5),
        (New-Marker $now.AddMinutes(-50) $now.AddMinutes(-50) $run 6))    # recorded last, after a clock correction
    $random = New-Object System.Random 1
    $wrong = 0
    foreach ($size in 3, 5) {
        $markers = $set[0..($size - 1)]
        $expected = if ($size -eq 3) { $p } else { $set[4] }
        foreach ($i in 1..100) {
            $order = @($markers | Sort-Object { $random.Next() })
            $cut = $random.Next(1, $size)
            $map = Merge-QuestarrRecentStops -Map @{} -Files $order[0..($cut - 1)]
            $map = Merge-QuestarrRecentStops -Map $map -Files $order[$cut..($size - 1)]
            if ($map[$g1].Time -ne $expected.Time) { $wrong++ }
        }
    }
    Check "200 random orders and splits" ($wrong -eq 0)

    Write-Host "An expired stop keeps beating a launch marker that cannot be deleted"
    Reset-Data
    $launch = [DateTime]::UtcNow.AddMinutes(-60)
    $stop = [DateTime]::UtcNow.AddMinutes(-20)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch)
    $file = (Get-PendingFiles)[0].FullName
    $handle = [System.IO.File]::Open($file, 'Open', 'Read', 'Read')    # readable, not deletable
    try {
        [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $stop -RecordedAt $stop -Seq (Get-SeqAt $stop))
        [void](Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow))
        Check "the launch file survived (deletion failed)" (Test-Path -LiteralPath $file)
        Check "the stop stays in the main map past the hold-back window" (Test-Near (Get-Main)[$g1].Time $stop)
        Check "readers keep the stop, the game is not held again" (-not (Test-InFlight (Get-Merged)[$g1]))
    }
    finally { $handle.Dispose() }
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow))    # deletes the file
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow))
    Check "once the file is gone, the next write prunes the expired stop" ((Get-PendingFiles).Count -eq 0 -and -not (Get-Main).ContainsKey($g1))

    Write-Host "A fallback file that cannot even be read still protects the stop that superseded it"
    Reset-Data
    $launch = [DateTime]::UtcNow.AddMinutes(-60)
    $stop = [DateTime]::UtcNow.AddMinutes(-20)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $launch.AddHours(24) -RecordedAt $launch -Seq (Get-SeqAt $launch)
    $file = (Get-PendingFiles)[0].FullName
    $handle = [System.IO.File]::Open($file, 'Open', 'ReadWrite', 'None')    # unreadable for now
    try {
        [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $stop -RecordedAt $stop -Seq (Get-SeqAt $stop))
        [void](Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow))
        Check "the expired stop is not pruned" (Test-Near (Get-Main)[$g1].Time $stop)
    }
    finally { $handle.Dispose() }
    Check "once readable again, the launch marker still loses" (-not (Test-InFlight (Get-Merged)[$g1]))

    Write-Host "Startup after a crash"
    Reset-Data
    $before = [DateTime]::UtcNow.AddHours(-2)
    $earlier = "earlier-run"                     # set by an earlier Playnite run
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g1 -Time $before.AddHours(24) -RecordedAt $before -Run $earlier)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g2 -Time $before.AddHours(24) -RecordedAt $before -Run $earlier
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g3 -Time ([DateTime]::UtcNow)
    Clear-QuestarrInFlightStops -DataDir $data
    $m = Get-Main
    Check "a fallback stop replaces the launch marker" ($m.ContainsKey($g1) -and -not (Test-InFlight $m[$g1].Time))
    Check "a launch marker of the earlier run is dropped" (-not $m.ContainsKey($g2))
    Check "a recent stop is folded in" ($m.ContainsKey($g3))
    Check "no fallback files left" ((Get-PendingFiles).Count -eq 0)

    Write-Host "Startup cleanup cannot delete a fallback file"
    Reset-Data
    [void](Set-QuestarrRecentStop -DataDir $data -Key $g2 -Time $before.AddHours(24) -RecordedAt $before -Run $earlier)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $before.AddHours(24) -RecordedAt $before -Run $earlier
    $file = (Get-PendingFiles)[0].FullName
    $handle = [System.IO.File]::Open($file, 'Open', 'Read', 'None')
    try { Clear-QuestarrInFlightStops -DataDir $data }
    finally { $handle.Dispose() }
    Check "the file survived (deletion failed)" (Test-Path -LiteralPath $file)
    $merged = Get-Merged
    Check "readers drop its launch marker of the earlier run" (-not $merged.ContainsKey($g1))
    Check "and the one in the main map" (-not $merged.ContainsKey($g2))
    $launch = [DateTime]::UtcNow
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g1 -Time $launch.AddHours(24))
    Check "a launch in this run is kept" (Test-InFlight (Get-Merged)[$g1])

    Write-Host "Main map written by an earlier version (bare timestamps)"
    Reset-Data
    $stop = [DateTime]::UtcNow.AddMinutes(-3)
    $legacy = @{ $g1 = $stop.ToString("o"); $g2 = $before.AddHours(24).ToString("o") }
    ConvertTo-Json -InputObject $legacy | Set-Content -Path (Join-Path $data "recent-stops.json") -Encoding UTF8
    $merged = Get-Merged
    Check "a bare stop time is read" (Test-Near $merged[$g1] $stop)
    Check "a bare launch marker of the earlier run is dropped" (-not $merged.ContainsKey($g2))
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g3 -Time ([DateTime]::UtcNow))
    $m = Get-Main
    Check "rewritten with the recording time" ((Test-Near $m[$g1].Time $stop) -and (Test-Near $m[$g1].RecordedAt $stop))

    Write-Host "A marker published while a fold runs stays"
    Reset-Data
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow.AddHours(24))
    $read = Read-QuestarrRecentStopFallbackFiles -DataDir $data
    $stop = [DateTime]::UtcNow
    Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time $stop
    Remove-QuestarrRecentStopFallbacks -Files $read
    Check "the new file is not deleted" ((Get-PendingFiles).Count -eq 1)
    Check "readers see its stop" (Test-Near (Get-Merged)[$g1] $stop)

    Write-Host "Startup removes only old temp files"
    Reset-Data
    New-Item -ItemType Directory -Path $pending -Force | Out-Null
    $old = Join-Path $pending "old.tmp"; Set-Content -Path $old -Value "x"
    (Get-Item $old).LastWriteTimeUtc = [DateTime]::UtcNow.AddMinutes(-5)
    $new = Join-Path $pending "new.tmp"; Set-Content -Path $new -Value "x"
    Clear-QuestarrInFlightStops -DataDir $data
    Check "old temp file removed" (-not (Test-Path $old))
    Check "fresh temp file (a writer may be busy) kept" (Test-Path $new)

    Write-Host "Two processes publish markers for the same game concurrently"
    Reset-Data
    $jobs = 1..2 | ForEach-Object {
        Start-Job -ArgumentList $ModulePath, $data, $g1, $mutexName, $importIsolated.ToString() {
            param($mp, $d, $k, $name, $import)
            . ([scriptblock]::Create($import)) $mp $name
            $bad = 0
            for ($i = 0; $i -lt 100; $i++) {
                try { Write-QuestarrRecentStopFallback -DataDir $d -Key $k -Time ([DateTime]::UtcNow) } catch { $bad++ }
            }
            $bad
        }
    }
    $results = $jobs | Wait-Job | Receive-Job
    $jobs | Remove-Job -Force
    Check "no failed writes" ((($results | Measure-Object -Sum).Sum) -eq 0)
    Check "every marker has its own file" ((Get-PendingFiles).Count -eq 200)
    Check "no temp files left" ((Get-TempFiles).Count -eq 0)
    [void](Save-QuestarrRecentStop -DataDir $data -Key $g2 -Time ([DateTime]::UtcNow))
    Check "one locked write folds them all" ((Get-PendingFiles).Count -eq 0 -and (Get-Main).ContainsKey($g1))

    Write-Host "Failures"
    Reset-Data
    Set-Content -Path $pending -Value "not a directory"
    $err = $null
    try { Write-QuestarrRecentStopFallback -DataDir $data -Key $g1 -Time ([DateTime]::UtcNow) } catch { $err = $_ }
    Check "a failed fallback write throws" ($null -ne $err)
    Remove-Item -Path $pending -Force
    $r = Save-QuestarrRecentStop -DataDir (Join-Path $data "missing\dir?") -Key "a/b" -Time ([DateTime]::UtcNow)
    Check "Save-QuestarrRecentStop never throws and reports the error" (-not $r.Saved -and $r.Error)

    Write-Host "Totals hold-back with a lost lock (GOG game, 40-minute session, stop hook not run yet)"
    Reset-Data
    $game = [PSCustomObject]@{
        Id = [Guid]::NewGuid(); Name = "Test game"; PluginId = [Guid]"aebe8b7c-6dc3-4a66-af31-e7375c6b5e9e"; GameId = "1"
        IsInstalled = $true; CompletionStatus = $null; Playtime = [uint64]7200
        IsRunning = $false; LastActivity = [DateTime]::UtcNow.AddMinutes(-40)
    }
    $api = [PSCustomObject]@{ Database = [PSCustomObject]@{ Games = @($game) } }
    $config = [PSCustomObject]@{ ServerUrl = "http://localhost"; TrackPlayTime = $true; SyncOnLibraryUpdate = $false }
    $w = New-QuestarrSyncWork -Api $api -Config $config -DataDir $data
    Check "without a marker the total would be sent" ($w.HeldTotals -eq 0 -and $w.GogTotals.Count -eq 1)
    Write-QuestarrRecentStopFallback -DataDir $data -Key $game.Id.ToString() -Time ([DateTime]::UtcNow.AddHours(24))
    $w = New-QuestarrSyncWork -Api $api -Config $config -DataDir $data
    Check "the fallback launch marker holds it back" ($w.HeldTotals -eq 1 -and $w.GogTotals.Count -eq 0)
}
finally {
    Remove-Item -Path $data -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ""
if ($script:failures -gt 0) {
    Write-Host "$($script:failures) check(s) failed" -ForegroundColor Red
    exit 1
}
Write-Host "All checks passed"
