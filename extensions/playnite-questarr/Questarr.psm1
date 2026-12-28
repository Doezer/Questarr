<#
    Questarr integration for Playnite (simplified build).

    Connects a Playnite install to a self-hosted Questarr server and keeps the
    two in step with ONE sync: it flushes queued play sessions, reports which
    games Questarr knows, imports everything Questarr is missing as owned
    games (the first sync backfills the whole library; later syncs only pick
    up new games), sends completion statuses, and sends the GOG/Epic play
    time totals the store plugins hold. Per-session play time is recorded as
    games close.

    Talks only to Questarr's /api/integration surface, authenticating with an
    integration API key minted in Settings -> Integrations.

    Threading: the menu command returns immediately and runs the whole sync in
    a background runspace, because inline work on the menu-action thread
    blocks Playnite's UI (Windows marks it "Not Responding" after ~5 seconds)
    and the progress-dialog route is dead on this build: ActivateGlobalProgress
    accepts a scriptblock delegate but never invokes it. When the background
    sync finishes it posts a Playnite notification with the summary.

    Scope rule: functions invoked through the menu dispatcher can fail to
    resolve module-level variables on this build (a null module variable
    produced an empty import batch and a "cannot index into a null array"
    crash before). Every function therefore uses only parameters and objects
    passed to it. The pure sync core (New-QuestarrSyncWork +
    Invoke-QuestarrSyncCore) never touches ambient state, so it runs in any
    runspace; the background script imports this module and calls it with the
    arguments it was handed. The only module-level state left is the
    playtime start map, used exclusively by the lifecycle hooks. That map is
    not guaranteed to survive either: on Playnite 10.67 it is null when the
    hooks run, so each hook re-creates it before use (see Get-QuestarrPlayStarts)
    and nothing depends on it beyond the ElapsedSeconds fallback.
#>

$ErrorActionPreference = "Stop"

# Playnite runs on Windows PowerShell 5.1, which still negotiates TLS 1.0 by
# default. Questarr is commonly reverse-proxied behind HTTPS, so opt in to
# TLS 1.2 or every request against such a setup fails at the handshake.
try {
    [Net.ServicePointManager]::SecurityProtocol =
        [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
}
catch {
    # Older frameworks without Tls12 in the enum: nothing to do but continue.
}

# Playnite game id -> UTC start time, filled by OnGameStarted. Hook scope only.
$script:PlayStarts = @{}

<#
    Returns the playtime start map, re-creating it when the module variable has
    been lost. Playnite 10.67 invokes the lifecycle hooks in a scope where
    $script:PlayStarts is null, which made OnGameStarted fail with "cannot
    index into a null array" and OnGameStopped fail on .Remove() before the
    session was queued, so no Playnite session ever reached Questarr.
#>
function Get-QuestarrPlayStarts {
    if ($null -eq $script:PlayStarts) { $script:PlayStarts = @{} }
    return $script:PlayStarts
}

function Get-QuestarrConfigPath {
    return (Join-Path $CurrentExtensionDataPath "config.json")
}

<#
    The API key is stored with DPAPI (ConvertFrom-SecureString), which encrypts
    it against the current Windows user account. That keeps the key unreadable
    to other users on the machine and to anything that merely copies the file
    off it. It is not protection against code running as this same user.

    An older config from the upstream build may carry MarkInstalledAsOwned or
    SyncPlayStatus fields; both are ignored on read (play status now rides
    along with every sync).
#>
function Save-QuestarrConfig {
    param(
        [Parameter(Mandatory)] [string] $ServerUrl,
        [Parameter(Mandatory)] [string] $ApiKey,
        [bool] $SyncOnLibraryUpdate = $false,
        [bool] $TrackPlayTime = $false
    )

    if (-not (Test-Path $CurrentExtensionDataPath)) {
        New-Item -ItemType Directory -Path $CurrentExtensionDataPath -Force | Out-Null
    }

    $secured = ConvertTo-SecureString -String $ApiKey -AsPlainText -Force |
        ConvertFrom-SecureString

    $config = [PSCustomObject]@{
        ServerUrl           = $ServerUrl.TrimEnd("/")
        ApiKeyEncrypted     = $secured
        SyncOnLibraryUpdate = $SyncOnLibraryUpdate
        TrackPlayTime       = $TrackPlayTime
    }

    $config | ConvertTo-Json -Depth 4 | Set-Content -Path (Get-QuestarrConfigPath) -Encoding UTF8
}

function Get-QuestarrConfig {
    $path = Get-QuestarrConfigPath
    if (-not (Test-Path $path)) {
        return $null
    }

    try {
        $raw = Get-Content -Path $path -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    catch {
        $__logger.Error("Questarr: unreadable config file: $($_.Exception.Message)")
        return $null
    }

    if (-not $raw.ServerUrl -or -not $raw.ApiKeyEncrypted) {
        return $null
    }

    try {
        $secure = ConvertTo-SecureString -String $raw.ApiKeyEncrypted
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        try {
            $apiKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
        }
        finally {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
    }
    catch {
        # DPAPI blobs are bound to the Windows user that wrote them, so this is
        # what a copied config or a different account looks like.
        $__logger.Error("Questarr: stored API key could not be decrypted: $($_.Exception.Message)")
        return $null
    }

    return [PSCustomObject]@{
        ServerUrl           = $raw.ServerUrl
        ApiKey              = $apiKey
        SyncOnLibraryUpdate = [bool]$raw.SyncOnLibraryUpdate
        TrackPlayTime       = [bool]$raw.TrackPlayTime
    }
}

<#
    Single entry point for every Questarr call.
#>
function Invoke-QuestarrApi {
    param(
        [Parameter(Mandatory)] $Config,
        [Parameter(Mandatory)] [string] $Path,
        [string] $Method = "Get",
        $Body = $null,
        [int] $TimeoutSec = 60
    )

    $uri = "$($Config.ServerUrl)/api/integration$Path"
    return Invoke-QuestarrHttpRequest -Uri $uri -ApiKey $Config.ApiKey -Method $Method -Body $Body -TimeoutSec $TimeoutSec
}

<#
    Raw HttpWebRequest, not Invoke-RestMethod: PowerShell forwards X-Api-Key
    across an automatic redirect (unlike Authorization, which HttpWebRequest
    strips on its own), and there is no -PreserveAuthorizationOnRedirect
    equivalent for a custom header -- so a redirect to an arbitrary third-party
    host must never be followed blindly with the key still attached.

    Invoke-RestMethod's own -MaximumRedirection 0 can't help decide this: on
    Windows PowerShell 5.1 it surfaces a blocked redirect as an
    InvalidOperationException with no Response attached at all, so there is no
    way to read the redirect's Location header and tell a same-host scheme
    upgrade (a reverse proxy enforcing https, or a trailing slash) from a
    redirect to somewhere else entirely. HttpWebRequest with
    AllowAutoRedirect = $false instead gives a real WebException carrying the
    3xx response, Location header included, so only a same-host redirect is
    followed (with the API key reattached by hand) and anything else still
    fails exactly the way a refused redirect always has -- including a
    same-host https -> http redirect, which would otherwise downgrade an
    https:// connection to sending the key in cleartext with no renewed
    warning at all.

    The body is encoded to UTF-8 bytes by hand because Invoke-RestMethod on
    PowerShell 5.1 otherwise sends JSON as ISO-8859-1, which mangles any
    non-ASCII game title (Pokemon, Okami, Nier Replicant ...) on the way up --
    writing raw bytes to the request stream here keeps that same fix.
#>
function Invoke-QuestarrHttpRequest {
    param(
        [Parameter(Mandatory)] [string] $Uri,
        [Parameter(Mandatory)] [string] $ApiKey,
        [string] $Method = "Get",
        $Body = $null,
        [int] $TimeoutSec = 60,
        [int] $RedirectsFollowed = 0
    )

    $request = [System.Net.WebRequest]::Create($Uri)
    $request.Method = $Method
    $request.Accept = "application/json"
    $request.Headers.Add("X-Api-Key", $ApiKey)
    $request.Timeout = $TimeoutSec * 1000
    # Timeout only covers getting the response headers; bound reading the body too.
    if ($request -is [System.Net.HttpWebRequest]) { $request.ReadWriteTimeout = $TimeoutSec * 1000 }
    $request.AllowAutoRedirect = $false

    if ($null -ne $Body) {
        $json = $Body | ConvertTo-Json -Depth 6 -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $request.ContentType = "application/json; charset=utf-8"
        $request.ContentLength = $bytes.Length
        $requestStream = $request.GetRequestStream()
        try {
            $requestStream.Write($bytes, 0, $bytes.Length)
        }
        finally {
            $requestStream.Close()
        }
    }

    try {
        $response = $request.GetResponse()
    }
    catch [System.Net.WebException] {
        $webResponse = $_.Exception.Response
        if ($null -ne $webResponse) {
            $status = [int]$webResponse.StatusCode
            if ($status -ge 300 -and $status -lt 400 -and $RedirectsFollowed -lt 1) {
                $location = $webResponse.Headers["Location"]
                $webResponse.Close()
                if ($location) {
                    $originalUri = [Uri]$Uri
                    $redirectUri = [Uri]::new($originalUri, $location)
                    # Same host only, and never downgrade https -> http: an
                    # https:// connection carries no consent to ever send the
                    # key in cleartext, so a same-host redirect to plain http
                    # is exactly as untrusted here as a redirect to a
                    # different host entirely, and falls through to the same
                    # refusal below.
                    $isDowngrade = $originalUri.Scheme -ieq "https" -and $redirectUri.Scheme -ieq "http"
                    if ($redirectUri.Host -ieq $originalUri.Host -and -not $isDowngrade) {
                        return Invoke-QuestarrHttpRequest -Uri $redirectUri.AbsoluteUri -ApiKey $ApiKey `
                            -Method $Method -Body $Body -TimeoutSec $TimeoutSec `
                            -RedirectsFollowed ($RedirectsFollowed + 1)
                    }
                }
            }
        }
        throw
    }

    try {
        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
        $text = $reader.ReadToEnd()
    }
    finally {
        $reader.Close()
        $response.Close()
    }

    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    return $text | ConvertFrom-Json
}

<#
    PowerShell wraps GetResponse() failures in a MethodInvocationException
    ("Exception calling GetResponse with 0 argument(s)"), whose .Response is
    null; the real WebException sits in InnerException. Without unwrapping,
    every HTTP error surfaces as "could not reach the server".
#>
function Get-QuestarrUnwrappedWebException {
    param([Parameter(Mandatory)] $ErrorRecord)

    $err = $ErrorRecord.Exception
    while ($err -and $err -isnot [System.Net.WebException] -and $err.InnerException) {
        $err = $err.InnerException
    }
    if ($err -is [System.Net.WebException]) { return $err }
    return $null
}

<#
    The response body of a failed request, when there is one. Questarr's
    validation errors (400) carry the exact reasons in this body.
#>
function Get-QuestarrErrorBody {
    param([Parameter(Mandatory)] $ErrorRecord)

    $we = Get-QuestarrUnwrappedWebException $ErrorRecord
    if ($null -eq $we -or $null -eq $we.Response) { return "" }

    try {
        $reader = New-Object System.IO.StreamReader($we.Response.GetResponseStream())
        try { return $reader.ReadToEnd() } finally { $reader.Close() }
    }
    catch {
        return ""
    }
}

<#
    Turns an exception from Invoke-QuestarrHttpRequest into something a user
    can act on. The status code matters here: 401 means the key is wrong,
    which is a very different fix from "the server is unreachable". A 3xx
    means Invoke-QuestarrHttpRequest found a redirect it refused to follow
    (anywhere but the exact same host) -- the API key never got sent there.
#>
function Get-QuestarrErrorMessage {
    param([Parameter(Mandatory)] $ErrorRecord)

    $we = Get-QuestarrUnwrappedWebException $ErrorRecord
    $response = if ($we) { $we.Response } else { $null }
    if ($null -ne $response -and $null -ne $response.StatusCode) {
        $status = [int]$response.StatusCode
        switch ($status) {
            401 { return "Questarr rejected the API key (401). Re-check the key in Settings -> Integrations." }
            403 { return "Questarr refused the request (403)." }
            404 { return "Questarr has no integration API at this address (404). Check the address, and that the server is new enough to expose /api/integration." }
            429 { return "Questarr is rate limiting this client (429). Try again shortly." }
            { $_ -ge 300 -and $_ -lt 400 } {
                return "Questarr tried to redirect this request (HTTP $status), which this extension " +
                    "refuses to follow -- the API key would otherwise be forwarded to whatever address the " +
                    "redirect points at. Check the configured server address in Settings -> Integrations."
            }
            default { return "Questarr returned HTTP $status. $($ErrorRecord.Exception.Message)" }
        }
    }

    if ($null -eq $we) {
        # Not an HTTP failure at all (a file or argument error, for example).
        return "Questarr sync operation failed: $($ErrorRecord.Exception.Message)"
    }

    return "Could not reach Questarr at the configured address. $($ErrorRecord.Exception.Message)"
}

function Get-QuestarrConfigOrWarn {
    $config = Get-QuestarrConfig
    if ($null -eq $config) {
        $PlayniteApi.Dialogs.ShowErrorMessage(
            "Questarr is not configured yet. Use Extensions -> Questarr -> Connect to Questarr first.",
            "Questarr")
        return $null
    }
    return $config
}

# -- Menu wiring --------------------------------------------------------------

function GetMainMenuItems {
    param($getMainMenuItemsArgs)

    $config = Get-QuestarrConfig
    $autoState = if ($config -and $config.SyncOnLibraryUpdate) { "ON" } else { "OFF" }
    $playState = if ($config -and $config.TrackPlayTime) { "ON" } else { "OFF" }

    $items = @()

    $connect = New-Object Playnite.SDK.Plugins.ScriptMainMenuItem
    $connect.Description = "Connect to Questarr..."
    $connect.FunctionName = "Invoke-QuestarrConnect"
    $connect.MenuSection = "@Questarr"
    $items += $connect

    $sync = New-Object Playnite.SDK.Plugins.ScriptMainMenuItem
    $sync.Description = "Sync library to Questarr (runs in the background)"
    $sync.FunctionName = "Invoke-QuestarrLibrarySync"
    $sync.MenuSection = "@Questarr"
    $items += $sync

    $toggle = New-Object Playnite.SDK.Plugins.ScriptMainMenuItem
    $toggle.Description = "Toggle automatic sync on library update (currently $autoState)"
    $toggle.FunctionName = "Invoke-QuestarrToggleAutoSync"
    $toggle.MenuSection = "@Questarr"
    $items += $toggle

    $track = New-Object Playnite.SDK.Plugins.ScriptMainMenuItem
    $track.Description = "Toggle sending finished play sessions to Questarr (currently $playState)"
    $track.FunctionName = "Invoke-QuestarrToggleTrackPlayTime"
    $track.MenuSection = "@Questarr"
    $items += $track

    return $items
}

function GetGameMenuItems {
    param($getGameMenuItemsArgs)

    $request = New-Object Playnite.SDK.Plugins.ScriptGameMenuItem
    $request.Description = "Request on Questarr"
    $request.FunctionName = "Invoke-QuestarrRequestGame"
    $request.MenuSection = "Questarr"

    return @($request)
}

# -- Actions ------------------------------------------------------------------

<#
    Whether $HostName names a machine on the caller's own local network rather
    than somewhere out on the internet: loopback, an RFC1918/link-local IP
    literal, or a hostname with no dot / an mDNS ".local" suffix (the two
    conventions actual home-network devices use -- "questarr", "nas",
    "questarr.local").

    A plain-HTTP address always gets a warn-and-continue choice rather than
    being refused outright -- this only decides how alarming that warning's
    wording is ("your own network" vs "outside your network, on the open
    internet"). It only has to be right about "this clearly isn't a local
    address", not perfectly classify every address, so a literal IP is
    checked precisely and a bare hostname is judged by convention rather than
    resolved over the network.
#>
function Test-QuestarrIsPrivateHost {
    param([Parameter(Mandatory)] [string] $HostName)

    if ($HostName -ieq "localhost") { return $true }

    $ip = $null
    if ([System.Net.IPAddress]::TryParse($HostName, [ref]$ip)) {
        if ([System.Net.IPAddress]::IsLoopback($ip)) { return $true }

        $bytes = $ip.GetAddressBytes()
        if ($ip.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork) {
            # 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 (link-local)
            if ($bytes[0] -eq 10) { return $true }
            if ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31) { return $true }
            if ($bytes[0] -eq 192 -and $bytes[1] -eq 168) { return $true }
            if ($bytes[0] -eq 169 -and $bytes[1] -eq 254) { return $true }
            return $false
        }
        # IPv6: unique local (fc00::/7) and link-local (fe80::/10)
        if (($bytes[0] -band 0xfe) -eq 0xfc) { return $true }
        if ($bytes[0] -eq 0xfe -and ($bytes[1] -band 0xc0) -eq 0x80) { return $true }
        return $false
    }

    # Not an IP literal: judge by the two conventions local-network devices
    # actually use, rather than spending a DNS round-trip on every Connect.
    return ($HostName -notlike "*.*") -or ($HostName -ilike "*.local")
}

function Invoke-QuestarrConnect {
    param($scriptMainMenuItemActionArgs)

    # A running sync keeps the connection it started with and shares the
    # session queue: switching servers under it could hand a queued session
    # to the wrong account.
    if ((Test-QuestarrWorkerRunning) -or
        ($CurrentExtensionDataPath -and (Test-QuestarrSyncLock -DataDir $CurrentExtensionDataPath))) {
        $PlayniteApi.Dialogs.ShowMessage("A Questarr sync is still running. Wait for it to finish, then connect again.", "Questarr") | Out-Null
        return
    }

    $existing = Get-QuestarrConfig
    $defaultUrl = if ($existing) { $existing.ServerUrl } else { "http://localhost:5000" }

    $urlResult = $PlayniteApi.Dialogs.SelectString(
        "Questarr server address (including http:// or https://):", "Questarr", $defaultUrl)
    if (-not $urlResult.Result) { return }

    $serverUrl = $urlResult.SelectedString.Trim()
    if ([string]::IsNullOrWhiteSpace($serverUrl)) {
        $PlayniteApi.Dialogs.ShowErrorMessage("A server address is required.", "Questarr")
        return
    }

    $parsedUri = $null
    if (-not [Uri]::TryCreate($serverUrl, [UriKind]::Absolute, [ref]$parsedUri) -or
        $parsedUri.Scheme -notin @("http", "https")) {
        $PlayniteApi.Dialogs.ShowErrorMessage(
            "'$serverUrl' is not a valid http:// or https:// address.", "Questarr")
        return
    }

    # Never a hard stop: it's the user's server and their call to make. But the
    # API key is a long-lived credential sent on every sync or request, unlike
    # a password typed once, so plain http:// always gets an explicit, loud
    # warning before it can proceed -- worded more strongly the further the
    # address is from "this is obviously just my own LAN".
    #
    # DnsSafeHost, not Host: Host keeps the [brackets] around an IPv6 literal,
    # which [System.Net.IPAddress]::TryParse inside Test-QuestarrIsPrivateHost
    # rejects outright -- that falls through to the hostname heuristic, which
    # would otherwise misclassify a public IPv6 address as local.
    if ($parsedUri.Scheme -eq "http") {
        $isLocal = $parsedUri.IsLoopback -or (Test-QuestarrIsPrivateHost $parsedUri.DnsSafeHost)
        $scopeWarning = if ($isLocal) {
            "'$serverUrl' is a plain http:// address on your local network."
        }
        else {
            "'$serverUrl' is a plain http:// address OUTSIDE your local network. " +
            "This is considerably riskier than a same-network address: the traffic can " +
            "cross the open internet in cleartext."
        }

        $proceed = $PlayniteApi.Dialogs.ShowMessage(
            "$scopeWarning`n`n" +
            "WARNING: your Questarr API key will be sent UNENCRYPTED on every sync or " +
            "request. Anyone able to observe this traffic -- on this network, or anywhere " +
            "between here and the server if it's remote -- can capture the key and use it " +
            "to read and modify your library.`n`n" +
            "Use an https:// address instead whenever you can (e.g. behind a reverse " +
            "proxy). Continue with plain http:// anyway?",
            "Questarr - Security Warning",
            [System.Windows.MessageBoxButton]::YesNo)
        if ($proceed -ne [System.Windows.MessageBoxResult]::Yes) { return }
    }

    $keyResult = $PlayniteApi.Dialogs.SelectString(
        "Questarr API key (Settings -> Integrations -> API Keys):", "Questarr", "")
    if (-not $keyResult.Result) { return }

    $apiKey = $keyResult.SelectedString.Trim()
    if ([string]::IsNullOrWhiteSpace($apiKey)) {
        $PlayniteApi.Dialogs.ShowErrorMessage("An API key is required.", "Questarr")
        return
    }

    $probe = [PSCustomObject]@{ ServerUrl = $serverUrl.TrimEnd("/"); ApiKey = $apiKey }

    try {
        $ping = Invoke-QuestarrApi -Config $probe -Path "/ping" -TimeoutSec 20
    }
    catch {
        $PlayniteApi.Dialogs.ShowErrorMessage((Get-QuestarrErrorMessage $_), "Questarr")
        return
    }

    # /ping also accepts read-only and other-purpose keys, but syncs and requests
    # would then fail with 403 on every run. Older servers send no scope field.
    if ($ping.scope -and $ping.scope -notin @("library:write", "all")) {
        $PlayniteApi.Dialogs.ShowErrorMessage(
            "This API key has the access '$($ping.scope)', which cannot sync or request games. " +
            "Create a key with the 'Library sync (Playnite)' access in Questarr (Settings -> Integrations -> API Keys).",
            "Questarr")
        return
    }

    # Only persist a credential that has actually been proven to work.
    Save-QuestarrConfig `
        -ServerUrl $serverUrl `
        -ApiKey $apiKey `
        -SyncOnLibraryUpdate $(if ($existing) { $existing.SyncOnLibraryUpdate } else { $false }) `
        -TrackPlayTime $(if ($existing) { $existing.TrackPlayTime } else { $false })

    $PlayniteApi.Dialogs.ShowMessage(
        "Connected to Questarr $($ping.version) as $($ping.authenticatedAs.username).",
        "Questarr")
}

function Invoke-QuestarrToggleAutoSync {
    param($scriptMainMenuItemActionArgs)

    $config = Get-QuestarrConfigOrWarn
    if ($null -eq $config) { return }

    $enabled = -not $config.SyncOnLibraryUpdate
    Save-QuestarrConfig `
        -ServerUrl $config.ServerUrl `
        -ApiKey $config.ApiKey `
        -SyncOnLibraryUpdate $enabled `
        -TrackPlayTime $config.TrackPlayTime

    $state = if ($enabled) { "enabled" } else { "disabled" }
    $PlayniteApi.Dialogs.ShowMessage(
        "Automatic sync on library update is now $state. The automatic sync is the same background push as the menu command: it adds new games, sends play status and play time totals.",
        "Questarr")
}

function Invoke-QuestarrToggleTrackPlayTime {
    param($scriptMainMenuItemActionArgs)

    $config = Get-QuestarrConfigOrWarn
    if ($null -eq $config) { return }

    $enabled = -not $config.TrackPlayTime
    Save-QuestarrConfig `
        -ServerUrl $config.ServerUrl `
        -ApiKey $config.ApiKey `
        -SyncOnLibraryUpdate $config.SyncOnLibraryUpdate `
        -TrackPlayTime $enabled

    $state = if ($enabled) { "enabled" } else { "disabled" }
    $PlayniteApi.Dialogs.ShowMessage(
        "Finished-play-session tracking is now $state. This records each session when a game closes. " +
        "GOG/Epic play-time totals are sent by every library sync regardless of this setting.", "Questarr")
}

# -- Store metadata (local constants only) ------------------------------------

<#
    Steam is the one Playnite library whose GameId maps cleanly onto an
    identifier Questarr also stores, so it gets an exact match instead of a
    title comparison. Returns 0 for any other game.
#>
function Get-QuestarrSteamAppId {
    param($Game)

    if ($Game.PluginId -eq [Guid]"cb91dfc9-b977-43bf-8e70-55f46e410fab") {
        $steamAppId = 0
        if ([int]::TryParse($Game.GameId, [ref]$steamAppId) -and $steamAppId -gt 0) {
            return $steamAppId
        }
    }
    return 0
}

function Format-QuestarrUtc {
    param([DateTime] $Value)

    return $Value.ToUniversalTime().ToString(
        "yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)
}

# -- Achievements (SuccessStory data) -----------------------------------------

<#
    Playnite itself has no achievements. The SuccessStory extension reads the
    GOG and Epic ones and keeps one JSON file per game in its extension data
    folder; this reads that file (never GOG or Epic) and returns the totals
    Questarr stores, or $null when the game has none.
#>
function Get-QuestarrAchievementTotals {
    param(
        [Parameter(Mandatory)] [string] $Path
    )

    try {
        if (-not (Test-Path -LiteralPath $Path)) { return $null }
        $data = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    catch { return $null }

    $items = @($data.Items)
    if ($items.Count -eq 0 -or $null -eq $items[0] -or $data.IsIgnored -eq $true) { return $null }

    $unlocked = 0
    $lastUnlocked = $null
    $rarest = $null
    foreach ($item in $items) {
        $when = $null
        if ($null -ne $item.DateUnlocked) {
            try {
                $when = [DateTime]::Parse([string]$item.DateUnlocked,
                    [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::RoundtripKind)
            }
            catch { $when = $null }
        }
        # SuccessStory stores a locked achievement with no date or the minimum date.
        if ($null -eq $when -or $when.Year -le 1) { continue }
        $unlocked += 1
        # SuccessStory marks an unlock with no known date as 1982 (or earlier): it counts as
        # unlocked but is never the last unlock.
        if ($when.Year -gt 1990 -and ($null -eq $lastUnlocked -or $when -gt $lastUnlocked)) {
            $lastUnlocked = $when
        }
        $percent = 0.0
        if (-not $item.NoRarety -and
            [double]::TryParse([string]$item.Percent, [Globalization.NumberStyles]::Float,
                [Globalization.CultureInfo]::InvariantCulture, [ref]$percent) -and
            $percent -gt 0 -and $percent -lt 100 -and
            ($null -eq $rarest -or $percent -lt $rarest.Percent)) {
            $rarest = @{ Name = [string]$item.Name; Percent = $percent }
        }
    }

    $result = @{ unlocked = $unlocked; total = $items.Count }
    if ($null -ne $lastUnlocked) { $result.lastUnlockedAt = Format-QuestarrUtc $lastUnlocked }
    if ($null -ne $rarest -and -not [string]::IsNullOrWhiteSpace($rarest.Name)) {
        $result.rarestName = $rarest.Name.Trim().Substring(0, [Math]::Min(500, $rarest.Name.Trim().Length))
        $result.rarestPercent = [Math]::Round($rarest.Percent, 1)
    }
    return $result
}

# -- The pure sync core (runs in any runspace; no ambient state) ---------------

<#
    Builds everything the sync needs from objects passed in, so the core can
    run inside a background runspace with no Playnite ambient variables.
    Everything the core touches afterwards is inside this object: paths,
    payloads and the config.

    -Api    Playnite's API object, used only here to read the games database.
    -Config the saved extension config.
    -DataDir the extension data directory, resolved by the caller.
#>
function New-QuestarrSyncWork {
    param(
        [Parameter(Mandatory)] $Api,
        [Parameter(Mandatory)] $Config,
        [Parameter(Mandatory)] [string] $DataDir
    )

    $syncEntries = New-Object System.Collections.ArrayList
    $statusEntries = New-Object System.Collections.ArrayList
    $gogTotals = New-Object System.Collections.ArrayList
    $epicTotals = New-Object System.Collections.ArrayList
    $achievementEntries = New-Object System.Collections.ArrayList
    $achievementCandidates = 0
    $successStoryDir = ""
    try {
        $successStoryDir = Join-Path $Api.Paths.ExtensionsDataPath "cebe6d32-8c46-4459-b993-5a5189d60788\SuccessStory"
    }
    catch { $successStoryDir = "" }
    $excluded = 0
    $heldTotals = 0
    $recentStops = Read-QuestarrRecentStopsFile -DataDir $DataDir

    $steamGuid = [Guid]"cb91dfc9-b977-43bf-8e70-55f46e410fab"
    $gogGuid = [Guid]"aebe8b7c-6dc3-4a66-af31-e7375c6b5e9e"
    $epicGuid = [Guid]"00000002-dbd1-46c6-b5d0-b1ba559d10e4"

    foreach ($game in $Api.Database.Games) {
        if ([string]::IsNullOrWhiteSpace($game.Name)) { continue }

        # A title longer than the server's 500-character limit is not worth
        # sending (a single such entry would make it reject the whole batch).
        # A title with no letter or digit at all is judged further down: it
        # can only match through a Steam App ID.
        $title = $game.Name.Trim()
        if ($title.Length -gt 500) {
            $excluded += 1
            continue
        }

        $steamAppId = 0
        if ($game.PluginId -eq $steamGuid) {
            $parsed = 0
            if ([int]::TryParse($game.GameId, [ref]$parsed) -and $parsed -gt 0) {
                $steamAppId = $parsed
            }
        }
        # The server's title normalizer only considers Latin letters and
        # digits, so a title containing none of them flattens to an empty key
        # that matches any other such title already stored. A title like that
        # can only be reconciled through its Steam App ID; without one it is
        # not sent at all (IGDB import by request, and manual adding, still
        # work for it).
        if ($steamAppId -le 0 -and $title -notmatch "[A-Za-z0-9]") {
            $excluded += 1
            continue
        }

        $platform = ""
        if ($game.PluginId -eq $steamGuid) { $platform = "steam" }
        elseif ($game.PluginId -eq $gogGuid) { $platform = "gog" }
        elseif ($game.PluginId -eq $epicGuid) { $platform = "epic" }

        $syncEntry = @{
            title      = $title
            externalId = $game.Id.ToString()
            installed  = [bool]$game.IsInstalled
        }
        if ($steamAppId -gt 0) { $syncEntry.steamAppId = $steamAppId }
        if ($platform) { $syncEntry.platform = $platform }
        [void]$syncEntries.Add($syncEntry)

        # Play status: only games that have a completion status in Playnite.
        $statusName = ""
        if ($null -ne $game.CompletionStatus) {
            $statusName = [string]$game.CompletionStatus.Name
        }
        if (-not [string]::IsNullOrWhiteSpace($statusName) -and
            $statusName.Length -le 100 -and $title.Length -le 500) {
            $statusEntry = @{
                title      = $title
                externalId = $game.Id.ToString()
                status     = $statusName
            }
            if ($platform) { $statusEntry.platform = $platform }
            if ($steamAppId -gt 0) { $statusEntry.steamAppId = $steamAppId }
            [void]$statusEntries.Add($statusEntry)
        }

        # Achievements: GOG/Epic games SuccessStory holds progress for.
        if (($game.PluginId -eq $gogGuid -or $game.PluginId -eq $epicGuid) -and
            $successStoryDir -and $title.Length -le 500) {
            $achievement = Get-QuestarrAchievementTotals `
                -Path (Join-Path $successStoryDir "$($game.Id.ToString()).json")
            if ($null -ne $achievement) {
                $achievement.title = $title
                $achievement.externalId = $game.Id.ToString()
                $achievement.store = $platform
                [void]$achievementEntries.Add($achievement)
            }
            else { $achievementCandidates++ }
        }

        # Play time totals: per store, at least ten minutes recorded.
        # The total is captured FIRST, then the hold-back is decided: if the
        # two reads straddle a session landing, the failure direction is an
        # over-held total (harmless, the next sync sends it), never a
        # double-counted one.
        $playtime = [uint64]$game.Playtime
        if (($game.PluginId -eq $gogGuid -or $game.PluginId -eq $epicGuid) -and
            $playtime -ge 600 -and $title.Length -le 500) {
            # Playnite adds the session to the total before OnGameStopped
            # queues it, so a sync in that gap would send the total as an
            # estimate and then the session too: the play time counts twice.
            # Hold the total while the game is running, and for 15 minutes
            # after it closed, keyed on the extension's own stop times
            # (Playnite stamps LastActivity at launch only, so a session
            # longer than the window would slip a LastActivity-keyed hold).
            # LastActivity stays as a backstop for the short gap before the hook
            # has written the stop time (sessions under the window).
            $holdWindow = [DateTime]::UtcNow.AddMinutes(-15)
            $recentStop = $recentStops[$game.Id.ToString()]
            if ([bool]$game.IsRunning -or
                ($null -ne $recentStop -and $recentStop.ToUniversalTime() -gt $holdWindow) -or
                ($null -ne $game.LastActivity -and $game.LastActivity.ToUniversalTime() -gt $holdWindow)) {
                $heldTotals += 1
                continue
            }
            $totalEntry = @{
                title           = $title
                externalId      = $game.Id.ToString()
                playtimeSeconds = [int64][Math]::Min($playtime, 100000000)
            }
            if ($null -ne $game.LastActivity) {
                $totalEntry.lastPlayedAt = Format-QuestarrUtc $game.LastActivity
            }
            if ($game.PluginId -eq $gogGuid) { [void]$gogTotals.Add($totalEntry) }
            else { [void]$epicTotals.Add($totalEntry) }
        }
    }

    return [PSCustomObject]@{
        Config        = $Config
        DataDir       = $DataDir
        SyncEntries   = $syncEntries
        StatusEntries = $statusEntries
        GogTotals     = $gogTotals
        EpicTotals    = $epicTotals
        AchievementEntries = $achievementEntries
        AchievementCandidates = $achievementCandidates
        Excluded      = $excluded
        HeldTotals    = $heldTotals
    }
}

function Read-QuestarrPlayQueueFile {
    param([Parameter(Mandatory)] [string] $DataDir)

    $path = Join-Path $DataDir "play-sessions-queue.json"
    if (-not (Test-Path $path)) { return @() }

    try {
        $raw = Get-Content -Path $path -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    catch {
        # Keep the damaged file aside: returning empty here would let the
        # next write replace the only copy with a fresh queue, losing every
        # session still in it. If it cannot be moved, throw so the caller
        # never proceeds to write over it.
        try {
            Move-Item -LiteralPath $path -Destination "$path.bad" -Force -ErrorAction Stop
        }
        catch {
            throw
        }
        return @()
    }
    if ($null -eq $raw) { return @() }
    return @($raw)
}

function Write-QuestarrPlayQueueFile {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        $Items
    )

    $path = Join-Path $DataDir "play-sessions-queue.json"
    $list = @($Items)
    if ($list.Count -gt 200) {
        # Evict the OLDEST sessions (by when they ended), not whatever sits
        # first: the drain reorders the queue to put unresolved sessions last.
        $kept = @(0..($list.Count - 1) |
            Sort-Object -Property @{ Expression = { [string]$list[$_].endedAt } }, @{ Expression = { $_ } } |
            Select-Object -Last 200 |
            Sort-Object)
        $list = @($kept | ForEach-Object { $list[$_] })
    }
    if (-not (Test-Path $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }
    $temp = "$path.tmp"
    ConvertTo-Json -InputObject $list -Depth 4 | Set-Content -Path $temp -Encoding UTF8
    if (Test-Path $path) {
        # PS 5.1 turns a $null backup path into an empty string, which
        # File.Replace rejects ("The path is not of a legal form");
        # [NullString]::Value passes a true null.
        [System.IO.File]::Replace($temp, $path, [NullString]::Value)
    }
    else {
        Move-Item -Path $temp -Destination $path
    }
}

<#
    Per-game UTC stop times, written by OnGameStopped under the queue mutex
    and pruned to the hold-back window on every write. Playnite only stamps
    LastActivity when a game STARTS (GamesEditor.UpdateGameState), so a
    window keyed on it would miss any session longer than the window; this
    map is the stop time the totals hold-back actually relies on. Each value
    is stored with when and by which Playnite run it was recorded
    ({ time; recordedAt; run; seq }).

    Read-QuestarrRecentStopsFile returns that map merged with the lock-free
    fallback markers (see Write-QuestarrRecentStopFallback), so every reader,
    the totals hold-back included, sees a marker the hooks could not write
    under the queue lock.
#>
function Read-QuestarrRecentStopsFile {
    param([Parameter(Mandatory)] [string] $DataDir)

    $entries = Read-QuestarrRecentStopEntries -DataDir $DataDir
    $map = @{}
    foreach ($k in $entries.Keys) { $map[$k] = $entries[$k].Time }
    return $map
}

<#
    The merged markers as entries { Time; RecordedAt; Run } per game id: Time is
    the value the hold-back uses (a stop time, or launch + 24 hours while the
    game is in flight), RecordedAt is when the hook recorded it, Run the
    Playnite run that recorded it (Get-QuestarrRunId).
#>
function Read-QuestarrRecentStopEntries {
    param([Parameter(Mandatory)] [string] $DataDir)

    # Fallbacks FIRST: a locked write updates the main file before it deletes
    # the fallback files it folded, so a file missed here is already in the map.
    $files = Read-QuestarrRecentStopFallbackFiles -DataDir $DataDir
    $map = Read-QuestarrRecentStopsMainFile -DataDir $DataDir
    return (Merge-QuestarrRecentStops -Map $map -Files $files)
}

<#
    One marker. -RecordedAt, -Run and -Seq are stored with the marker, so the
    order of two markers never depends on when they are read, and readers
    can tell which Playnite run set it. A value written by an earlier
    version has neither: its recording time is inferred from the value (an
    in-flight marker is written 24 hours ahead of its launch, a real stop is
    never in the future), it belongs to no run, and both are stored with it
    on the next write.
#>
function New-QuestarrRecentStopEntry {
    param(
        [Parameter(Mandatory)] [DateTime] $Time,
        $RecordedAt = $null,
        [string] $Run = "",
        $Seq = $null
    )

    $t = $Time.ToUniversalTime()
    if ($null -ne $RecordedAt) {
        $r = ([DateTime]$RecordedAt).ToUniversalTime()
    }
    elseif ($t -gt [DateTime]::UtcNow) {
        $r = $t.AddHours(-24)
    }
    else {
        $r = $t
    }
    $s = $null
    if ($null -ne $Seq -and [string]$Seq -ne "") { $s = [long]$Seq }
    return [PSCustomObject]@{ Time = $t; RecordedAt = $r; Run = $Run; Seq = $s }
}

<#
    True when marker $A ranks at or above marker $B:

    - A marker of the current run beats one of any other run, which can only
      be an earlier one.
    - Two markers of the current run compare by -Seq, the monotonic
      performance counter (Stopwatch.GetTimestamp) read when the hook ran: it
      never moves backward, whatever happens to the clock.
    - All others compare by RecordedAt, even within one earlier run. Only
      stop times are left there (readers drop their in-flight markers), so
      the latest one simply holds the game for the full window.

    Each group uses one key only, so this is a total order: the winner of any
    number of markers does not depend on the order they are compared in, nor
    on some of them being merged earlier and others only later.
#>
function Test-QuestarrMarkerNewer {
    param($A, $B, [string] $RunId = (Get-QuestarrRunId))

    # Every marker of this run has a Seq; one without is ranked like the others.
    $aCurrent = $RunId -ne "" -and $A.Run -eq $RunId -and $null -ne $A.Seq
    $bCurrent = $RunId -ne "" -and $B.Run -eq $RunId -and $null -ne $B.Seq
    if ($aCurrent -ne $bCurrent) { return $aCurrent }
    if ($aCurrent) { return ($A.Seq -ge $B.Seq) }
    return ($A.RecordedAt -ge $B.RecordedAt)
}

function ConvertFrom-QuestarrUtcText {
    param($Value)

    if ($Value -is [DateTime]) { return $Value.ToUniversalTime() }
    return [DateTime]::Parse(
        [string]$Value,
        [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal)
}

<#
    Identifies this Playnite run: the process id and the process creation
    time, both fixed for the life of the process and shared by the
    background sync runspace. Only ever compared for equality, so a clock
    correction cannot make a marker of this run look like one of an earlier
    run. Lazy, like $script:PlayStarts, because Playnite can drop
    module-scope state. Empty when unknown.
#>
function Get-QuestarrRunId {
    if ($null -eq $script:QuestarrRunId) {
        try {
            $p = [System.Diagnostics.Process]::GetCurrentProcess()
            $script:QuestarrRunId = "{0}-{1}" -f $p.Id, $p.StartTime.ToFileTimeUtc()
        }
        catch {
            $script:QuestarrRunId = ""
        }
    }
    return $script:QuestarrRunId
}

<#
    An in-flight marker set by another Playnite run is debris: no game
    launched by an earlier run is still being tracked (the same rule the
    startup cleanup applies). Readers drop it, so a marker the startup
    cleanup could not delete never comes back. When the current run is
    unknown, nothing is dropped.
#>
function Test-QuestarrStaleInFlight {
    param($Entry, [string] $RunId)

    return ($RunId -ne "" -and $Entry.Time -gt $Entry.RecordedAt.AddHours(1) -and $Entry.Run -ne $RunId)
}

<#
    Merges per-game markers, keeping for each game the one recorded LAST: a
    stop time beats the in-flight marker of its own launch, and the in-flight
    marker of a new launch beats an earlier stop time, whichever file holds
    which. Fallback files are written without the lock, so neither side can
    be assumed newer. -Map holds entries from Read-QuestarrRecentStopsMainFile,
    -Files entries from Read-QuestarrRecentStopFallbackFiles. In-flight
    markers of another Playnite run are dropped.
#>
function Merge-QuestarrRecentStops {
    param($Map, $Files)

    $runId = Get-QuestarrRunId
    $merged = @{}
    foreach ($k in $Map.Keys) {
        if (-not (Test-QuestarrStaleInFlight $Map[$k] $runId)) { $merged[$k] = $Map[$k] }
    }
    foreach ($f in @($Files)) {
        if (Test-QuestarrStaleInFlight $f $runId) { continue }
        if (-not $merged.ContainsKey($f.Key) -or (Test-QuestarrMarkerNewer $f $merged[$f.Key] $runId)) {
            $merged[$f.Key] = [PSCustomObject]@{ Time = $f.Time; RecordedAt = $f.RecordedAt; Run = $f.Run; Seq = $f.Seq }
        }
    }
    return $merged
}

<#
    The main map as entries per game id. A value is either an object
    { time; recordedAt; run; seq } or, from an earlier version, a bare timestamp.
#>
function Read-QuestarrRecentStopsMainFile {
    param([Parameter(Mandatory)] [string] $DataDir)

    $path = Join-Path $DataDir "recent-stops.json"
    if (-not (Test-Path $path)) { return @{} }
    try {
        $raw = Get-Content -Path $path -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -eq $raw) { return @{} }
        $map = @{}
        foreach ($p in $raw.PSObject.Properties) {
            try {
                $v = $p.Value
                if ($v -is [string] -or $v -is [DateTime]) {
                    $map[$p.Name] = New-QuestarrRecentStopEntry -Time (ConvertFrom-QuestarrUtcText $v)
                }
                else {
                    $map[$p.Name] = New-QuestarrRecentStopEntry `
                        -Time (ConvertFrom-QuestarrUtcText $v.time) `
                        -RecordedAt (ConvertFrom-QuestarrUtcText $v.recordedAt) `
                        -Run ([string]$v.run) `
                        -Seq $v.seq
                }
            }
            catch {
                # A value that is not a timestamp is debris; ignore it.
            }
        }
        return $map
    }
    catch {
        return @{}
    }
}

<#
    Writes the main map. -KeepKeys are games that still have fallback files
    (readable or not): they are not pruned, because a fallback file that cannot be
    deleted must keep losing to the newer marker that superseded it. The
    next write reads the surviving file again and keeps the entry again;
    once the file is gone, the entry is pruned as usual.
#>
function Write-QuestarrRecentStopsFile {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        $Map,
        $KeepKeys = @()
    )

    if (-not (Test-Path $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }
    # Prune to the hold-back window so the file stays the size of the
    # games actually played in the last quarter hour.
    $cutoff = [DateTime]::UtcNow.AddMinutes(-15)
    $pinned = @{}
    foreach ($k in @($KeepKeys)) { $pinned[[string]$k] = $true }
    $keep = @{}
    foreach ($k in $Map.Keys) {
        $entry = $Map[$k]
        if ($entry.Time -gt $cutoff -or $pinned.ContainsKey($k)) {
            $keep[$k] = [ordered]@{
                time       = $entry.Time.ToString("o")
                recordedAt = $entry.RecordedAt.ToString("o")
                run        = [string]$entry.Run
                seq        = [string]$entry.Seq
            }
        }
    }
    $path = Join-Path $DataDir "recent-stops.json"
    $temp = "$path.tmp"
    ConvertTo-Json -InputObject $keep -Depth 3 | Set-Content -Path $temp -Encoding UTF8
    if (Test-Path $path) {
        [System.IO.File]::Replace($temp, $path, [NullString]::Value)
    }
    else {
        Move-Item -Path $temp -Destination $path
    }
}

<#
    A named mutex serializes every queue file mutation between the lifecycle
    hooks, the menu thread and the background runspace (all in this process,
    plus any second Playnite window): reads and writes of the queue never
    interleave, so a session queued while a flush is running cannot be
    clobbered by its write-back.
#>
function Get-QuestarrQueueMutex {
    return New-Object System.Threading.Mutex($false, "Global\PlayniteQuestarrPlayQueue")
}

function Wait-QuestarrQueueMutex {
    param(
        [Parameter(Mandatory)] [System.Threading.Mutex] $Mutex,
        [int] $Seconds = 10
    )

    try {
        return $Mutex.WaitOne([TimeSpan]::FromSeconds($Seconds))
    }
    catch [System.Threading.AbandonedMutexException] {
        # The previous holder died without releasing; the mutex is held now.
        return $true
    }
}

<#
    Appends one finished session to the queue under the mutex. Returns $true
    when the entry is safely on disk.
#>
function Add-QuestarrQueuedSession {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        [Parameter(Mandatory)] $Entry
    )

    $mutex = Get-QuestarrQueueMutex
    $acquired = $false
    try {
        $acquired = Wait-QuestarrQueueMutex $Mutex
        if (-not $acquired) { return $false }
        $queue = @(Read-QuestarrPlayQueueFile -DataDir $DataDir)
        Write-QuestarrPlayQueueFile -DataDir $DataDir -Items ($queue + $Entry)
        return $true
    }
    finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

<#
    Number of sessions currently queued, read under the mutex; -1 when the
    lock cannot be taken or the file cannot be read (state unknown).
#>
function Get-QuestarrQueueCount {
    param([Parameter(Mandatory)] [string] $DataDir)

    $mutex = Get-QuestarrQueueMutex
    $acquired = $false
    try {
        $acquired = Wait-QuestarrQueueMutex $mutex
        if (-not $acquired) { return -1 }
        return @(Read-QuestarrPlayQueueFile -DataDir $DataDir).Count
    }
    catch { return -1 }
    finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

<#
    The Playnite game ids that still have a session in the queue, read under
    the queue mutex. $null when the queue cannot be read; an entry that has no
    id (written by an older version) adds the key "" so the caller can hold
    everything back.
#>
function Get-QuestarrQueuedExternalIds {
    param([Parameter(Mandatory)] [string] $DataDir)

    $mutex = Get-QuestarrQueueMutex
    $acquired = $false
    try {
        $acquired = Wait-QuestarrQueueMutex $mutex
        if (-not $acquired) { return $null }
        $ids = @{}
        foreach ($entry in @(Read-QuestarrPlayQueueFile -DataDir $DataDir)) {
            $id = [string]$entry.externalId
            $ids[$id] = $true
        }
        return $ids
    }
    catch { return $null }
    finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

<#
    Records one per-game timestamp in the recent-stops map under the queue
    mutex. OnGameStarted writes a time 24 hours ahead ("in flight": the
    totals hold-back treats the game as busy until its stop time replaces
    it), OnGameStopped writes the real stop time. -RecordedAt is when the
    hook recorded it. Returns $true when saved.
#>
function Set-QuestarrRecentStop {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        [Parameter(Mandatory)] [string] $Key,
        [Parameter(Mandatory)] [DateTime] $Time,
        [DateTime] $RecordedAt = [DateTime]::UtcNow,
        [string] $Run = (Get-QuestarrRunId),
        $Seq = [System.Diagnostics.Stopwatch]::GetTimestamp()
    )

    $mutex = Get-QuestarrQueueMutex
    $acquired = $false
    try {
        $acquired = Wait-QuestarrQueueMutex $mutex
        if (-not $acquired) { return $false }
        # Fold any fallback markers into the map while the lock is held, then
        # delete exactly the files that were folded.
        $files = Read-QuestarrRecentStopFallbackFiles -DataDir $DataDir
        $stops = Merge-QuestarrRecentStops `
            -Map (Read-QuestarrRecentStopsMainFile -DataDir $DataDir) -Files $files
        # A hook delayed past a later marker for the same game must not undo it.
        $entry = New-QuestarrRecentStopEntry -Time $Time -RecordedAt $RecordedAt -Run $Run -Seq $Seq
        if (-not $stops.ContainsKey($Key) -or (Test-QuestarrMarkerNewer $entry $stops[$Key])) {
            $stops[$Key] = $entry
        }
        Write-QuestarrRecentStopsFile -DataDir $DataDir -Map $stops `
            -KeepKeys (Get-QuestarrRecentStopFallbackKeys -DataDir $DataDir)
        Remove-QuestarrRecentStopFallbacks -Files $files
        return $true
    }
    finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

<#
    Lock-free fallback for a per-game marker, written without the queue mutex
    when Set-QuestarrRecentStop cannot take the lock or fails, so a lock
    timeout no longer drops the in-flight marker and the totals hold-back
    keeps holding the game.

    Every write publishes a NEW file in recent-stops.pending, named
    "<game id>~<unique id>.txt" (temp file, then Move to a name nobody else
    uses), so writers never overwrite or race each other. The file holds the
    marker on its first line, when it was recorded on its second, the
    Playnite run that recorded it on its third and its position within that
    run on its fourth (see Test-QuestarrMarkerNewer). Readers
    merge all files with the map, keeping per game the marker recorded last. The next
    locked write of any game folds them into the map and deletes exactly the
    files it read; a file published meanwhile has a new name and stays.
#>
function Get-QuestarrRecentStopFallbackDir {
    param([Parameter(Mandatory)] [string] $DataDir)
    return (Join-Path $DataDir "recent-stops.pending")
}

function Write-QuestarrRecentStopFallback {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        [Parameter(Mandatory)] [string] $Key,
        [Parameter(Mandatory)] [DateTime] $Time,
        [DateTime] $RecordedAt = [DateTime]::UtcNow,
        [string] $Run = (Get-QuestarrRunId),
        $Seq = [System.Diagnostics.Stopwatch]::GetTimestamp()
    )

    if ($Key.IndexOfAny([System.IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $Key.Contains("~")) {
        throw "game id '$Key' is not usable as a file name"
    }
    $dir = Get-QuestarrRecentStopFallbackDir -DataDir $DataDir
    if (-not (Test-Path $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $id = [Guid]::NewGuid().ToString("N")
    $path = Join-Path $dir ("{0}~{1}.txt" -f $Key, $id)
    $temp = Join-Path $dir "$id.tmp"
    try {
        # Readers only pick up *.txt, so they never see a half-written file.
        [System.IO.File]::WriteAllText($temp, ("{0}`n{1}`n{2}`n{3}" -f
                $Time.ToUniversalTime().ToString("o"), $RecordedAt.ToUniversalTime().ToString("o"), $Run, $Seq))
        [System.IO.File]::Move($temp, $path)
    }
    finally {
        # Never leave the temp file behind, whatever failed.
        if (Test-Path -LiteralPath $temp) {
            Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
        }
    }
}

<#
    Every fallback file as an entry { Path; Key; Time; RecordedAt; Run; Seq }.
    Unreadable files and names not of the "<game id>~<unique id>.txt" form
    are skipped.
#>
function Read-QuestarrRecentStopFallbackFiles {
    param([Parameter(Mandatory)] [string] $DataDir)

    $entries = New-Object System.Collections.ArrayList
    $dir = Get-QuestarrRecentStopFallbackDir -DataDir $DataDir
    if (-not (Test-Path $dir)) { return , $entries }
    foreach ($file in @(Get-ChildItem -Path $dir -Filter "*.txt" -File -ErrorAction SilentlyContinue)) {
        $sep = $file.BaseName.IndexOf("~")
        if ($sep -lt 1) { continue }
        try {
            $lines = @([System.IO.File]::ReadAllText($file.FullName).Split(
                    [char[]]"`r`n", [StringSplitOptions]::RemoveEmptyEntries))
            $recordedAt = $null
            if ($lines.Count -ge 2) { $recordedAt = ConvertFrom-QuestarrUtcText $lines[1].Trim() }
            $run = ""
            if ($lines.Count -ge 3) { $run = $lines[2].Trim() }
            $seq = $null
            if ($lines.Count -ge 4) { $seq = [long]$lines[3].Trim() }
            $entry = New-QuestarrRecentStopEntry -Time (ConvertFrom-QuestarrUtcText $lines[0].Trim()) -RecordedAt $recordedAt -Run $run -Seq $seq
        }
        catch {
            # Deleted meanwhile, or debris; ignore it.
            continue
        }
        [void]$entries.Add([PSCustomObject]@{
            Path       = $file.FullName
            Key        = $file.BaseName.Substring(0, $sep)
            Time       = $entry.Time
            RecordedAt = $entry.RecordedAt
            Run        = $entry.Run
            Seq        = $entry.Seq
        })
    }
    return , $entries
}

<#
    The game id of every fallback file, taken from the file names, so a file
    that cannot be read right now still counts (Write-QuestarrRecentStopsFile
    -KeepKeys).
#>
function Get-QuestarrRecentStopFallbackKeys {
    param([Parameter(Mandatory)] [string] $DataDir)

    $keys = @{}
    $dir = Get-QuestarrRecentStopFallbackDir -DataDir $DataDir
    if (Test-Path $dir) {
        foreach ($file in @(Get-ChildItem -Path $dir -Filter "*.txt" -File -ErrorAction SilentlyContinue)) {
            $sep = $file.BaseName.IndexOf("~")
            if ($sep -ge 1) { $keys[$file.BaseName.Substring(0, $sep)] = $true }
        }
    }
    return @($keys.Keys)
}

<#
    Deletes exactly the fallback files that were folded into the map (-Files,
    as read before the fold). Called under the queue lock. Each publish has
    its own file name, so a marker published after the read is never deleted
    here. Best effort: a file that cannot be deleted is harmless, because
    markers merge by the order they were recorded in (stored with each marker, so
    the order never changes), the map keeps the marker that superseded it
    (Write-QuestarrRecentStopsFile -KeepKeys), and readers drop an in-flight
    marker of an earlier Playnite run. The next locked write tries again.
#>
function Remove-QuestarrRecentStopFallbacks {
    param($Files)

    foreach ($f in @($Files)) {
        Remove-Item -LiteralPath $f.Path -Force -ErrorAction SilentlyContinue
    }
}

<#
    Records a per-game marker for the lifecycle hooks: under the queue lock
    when it can be taken, otherwise in the lock-free fallback file. Never
    throws. Returns an object with Saved (the marker is on disk), Fallback (it
    went to the fallback file) and Error (why nothing could be saved).
#>
function Save-QuestarrRecentStop {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        [Parameter(Mandatory)] [string] $Key,
        [Parameter(Mandatory)] [DateTime] $Time
    )

    # Recorded when the hook ran, not when the lock wait ended.
    $recordedAt = [DateTime]::UtcNow
    $seq = [System.Diagnostics.Stopwatch]::GetTimestamp()
    $lockError = "queue lock timed out"
    try {
        if (Set-QuestarrRecentStop -DataDir $DataDir -Key $Key -Time $Time -RecordedAt $recordedAt -Seq $seq) {
            return [PSCustomObject]@{ Saved = $true; Fallback = $false; Error = $null }
        }
    }
    catch {
        $lockError = $_.Exception.Message
    }
    try {
        Write-QuestarrRecentStopFallback -DataDir $DataDir -Key $Key -Time $Time -RecordedAt $recordedAt -Seq $seq
        return [PSCustomObject]@{ Saved = $true; Fallback = $true; Error = $null }
    }
    catch {
        return [PSCustomObject]@{
            Saved = $false; Fallback = $false
            Error = "$lockError; fallback file: $($_.Exception.Message)"
        }
    }
}

<#
    At startup no game of an earlier run is tracked, so an "in flight" marker
    set by an earlier run is debris from a crash; drop it so the
    hold-back cannot outlive the run that set it. Readers drop such markers
    too (Merge-QuestarrRecentStops), so a file this cleanup cannot delete
    never brings one back; the cleanup only keeps the files small.
#>
function Clear-QuestarrInFlightStops {
    param([Parameter(Mandatory)] [string] $DataDir)

    $mutex = Get-QuestarrQueueMutex
    $acquired = $false
    try {
        $acquired = Wait-QuestarrQueueMutex $mutex
        if (-not $acquired) { return }
        # The merge folds the fallback files in and drops the stale in-flight
        # markers: a fallback stop time still replaces the marker of its launch.
        $files = Read-QuestarrRecentStopFallbackFiles -DataDir $DataDir
        $main = Read-QuestarrRecentStopsMainFile -DataDir $DataDir
        $stops = Merge-QuestarrRecentStops -Map $main -Files $files
        if ($stops.Count -ne $main.Count -or $files.Count -gt 0) {
            Write-QuestarrRecentStopsFile -DataDir $DataDir -Map $stops `
                -KeepKeys (Get-QuestarrRecentStopFallbackKeys -DataDir $DataDir)
        }
        Remove-QuestarrRecentStopFallbacks -Files $files
        # Temp files of a fallback write cut short by a crash or process exit.
        # Skip recent ones: a hook may be publishing right now without the lock.
        $dir = Get-QuestarrRecentStopFallbackDir -DataDir $DataDir
        if (Test-Path $dir) {
            $stale = [DateTime]::UtcNow.AddMinutes(-1)
            Get-ChildItem -Path $dir -Filter "*.tmp" -File -ErrorAction SilentlyContinue |
                Where-Object { $_.LastWriteTimeUtc -lt $stale } |
                Remove-Item -Force -ErrorAction SilentlyContinue
        }
    }
    finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

<#
    Drains the queue: snapshots it under the mutex, sends each entry OUTSIDE
    the lock (network waits never hold it), then re-takes the lock, re-reads
    the file and removes only the entries actually acknowledged or
    permanently rejected. A session appended while the sends were running
    stays on disk untouched.

    Returns @{ Sent; Dropped; Remaining; Retained; Unknown; RetryReason }:
    Sent are accepted by Questarr, Dropped are permanently rejected, Remaining
    are still queued and can land (these gate the store totals), Retained are
    sessions whose game Questarr does not know yet: they are only dropped
    once the import confirmed the game cannot be matched
    ($ConfirmedMissingIds, by Playnite game id) or after a week, otherwise
    they wait for a later import. Unknown is set when the queue could not be
    read safely (lock timeout): nothing was touched. RetryReason carries the
    HTTP status that stopped the drain. A transient failure stops the drain
    early and leaves everything unsent on disk; the server dedupes a re-sent
    session by its start time, so a duplicate send is harmless.
#>
function Invoke-QuestarrQueueDrain {
    param(
        [Parameter(Mandatory)] $Config,
        [Parameter(Mandatory)] [string] $DataDir,
        $GameIdByExternalId = @{},
        $ConfirmedMissingIds = @{}
    )

    $result = @{ Sent = 0; Dropped = 0; Remaining = 0; Retained = 0; Unknown = $false; RetryReason = "" }
    $mutex = Get-QuestarrQueueMutex
    try {
        if (-not (Wait-QuestarrQueueMutex $Mutex)) {
            # Someone else holds the queue. Reading it without the lock could
            # quarantine a file the owner is rewriting, so touch nothing and
            # report the state as unknown; the next drain retries.
            $result.Unknown = $true
            return $result
        }
        $snapshot = $null
        try { $snapshot = @(Read-QuestarrPlayQueueFile -DataDir $DataDir) }
        finally { $mutex.ReleaseMutex() }

        $sends = New-Object System.Collections.ArrayList
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        $stopped = $false
        foreach ($entry in $snapshot) {
            if (-not $stopped -and [DateTime]::UtcNow -ge $deadline) { $stopped = $true }
            if ($stopped) { break }
            $sessionGameId = $GameIdByExternalId[[string]$entry.externalId]
            $outcome = Send-QuestarrPlaySession -Config $Config -Entry $entry -GameId $sessionGameId
            if ($outcome -like "retry*") {
                $result.RetryReason = $outcome.Substring([Math]::Min(6, $outcome.Length))
                break
            }
            $appIdPart = if ($entry.steamAppId) { "|$($entry.steamAppId)" } else { "" }
            [void]$sends.Add(@{ Key = "$($entry.title)|$($entry.startedAt)|$($entry.endedAt)$appIdPart"; Outcome = $outcome })
        }

        if (-not (Wait-QuestarrQueueMutex $Mutex)) {
            # Acknowledged entries stay queued and will be re-sent later; the
            # server's start-time dedup makes that harmless. The queue is not
            # read without the lock.
            $result.Unknown = $true
            return $result
        }
        try {
            $latest = @(Read-QuestarrPlayQueueFile -DataDir $DataDir)
            $sentKeys = @{}
            $droppedKeys = @{}
            $notFoundKeys = @{}
            foreach ($s in $sends) {
                if ($s.Outcome -eq "sent") { $sentKeys[$s.Key] = $true }
                elseif ($s.Outcome -eq "skipped") { $droppedKeys[$s.Key] = $true }
                elseif ($s.Outcome -eq "notfound") { $notFoundKeys[$s.Key] = $true }
            }
            $weekAgo = [DateTime]::UtcNow.AddDays(-7)
            $keep = New-Object System.Collections.ArrayList
            # Unresolved sessions go behind the rest of the queue so they cannot
            # use up the drain's time budget ahead of sessions not yet tried.
            $deferred = New-Object System.Collections.ArrayList
            $retained = 0
            $dropped = 0
            foreach ($entry in $latest) {
                $appIdPart = if ($entry.steamAppId) { "|$($entry.steamAppId)" } else { "" }
                $key = "$($entry.title)|$($entry.startedAt)|$($entry.endedAt)$appIdPart"
                if ($sentKeys.ContainsKey($key)) { continue }
                if ($droppedKeys.ContainsKey($key)) { $dropped += 1; continue }
                if ($notFoundKeys.ContainsKey($key)) {
                    # The game is absent from Questarr right now. Drop the
                    # session only when the import confirmed it cannot be
                    # matched, or when it is too old to ever matter; otherwise
                    # keep it for a later import.
                    $confirmed = $ConfirmedMissingIds.ContainsKey([string]$entry.externalId)
                    $old = $false
                    try {
                        $ended = [DateTime]::Parse(
                            [string]$entry.endedAt,
                            [Globalization.CultureInfo]::InvariantCulture,
                            [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal)
                        $old = ($ended -lt $weekAgo)
                    }
                    catch { }
                    if ($confirmed -or $old) { $dropped += 1; continue }
                    $retained += 1
                    [void]$deferred.Add($entry)
                    continue
                }
                [void]$keep.Add($entry)
            }
            foreach ($entry in $deferred) { [void]$keep.Add($entry) }
            Write-QuestarrPlayQueueFile -DataDir $DataDir -Items $keep.ToArray()
            $result.Sent = $sentKeys.Count
            $result.Dropped = $dropped
            $result.Retained = $retained
            $result.Remaining = $keep.Count - $retained
        }
        finally { $mutex.ReleaseMutex() }
    }
    finally {
        $mutex.Dispose()
    }
    return $result
}

<#
    Sends one finished session. Returns "sent", "skipped" (the server will never
    accept it), "notfound" (the game is not in Questarr right now) or
    "retry:<status>" (worth trying again later; the HTTP status, 0 when there
    was no response, travels with it so the reason can be logged).
#>
function Send-QuestarrPlaySession {
    param(
        [Parameter(Mandatory)] $Config,
        [Parameter(Mandatory)] $Entry,
        [string] $GameId = ""
    )

    $body = @{
        title     = $Entry.title
        startedAt = $Entry.startedAt
        endedAt   = $Entry.endedAt
    }
    # The server matches a session by gameId first, then the Steam App ID,
    # then an exactly-normalized title; an edition-suffixed title fails that
    # last one, so the id (learned from the import in the same sync, or a
    # previous one) is what makes the session land on the right game.
    if ($GameId) { $body.gameId = $GameId }
    if ($Entry.steamAppId -and [int]$Entry.steamAppId -gt 0) {
        $body.steamAppId = [int]$Entry.steamAppId
    }

    try {
        Invoke-QuestarrApi -Config $Config -Path "/play-sessions" -Method "Post" -Body $body `
            -TimeoutSec 10 | Out-Null
        return "sent"
    }
    catch {
        $we = Get-QuestarrUnwrappedWebException $_
        $response = if ($we) { $we.Response } else { $null }
        $status = if ($null -ne $response) { [int]$response.StatusCode } else { 0 }

        if ($status -eq 404) {
            $text = ""
            try {
                $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
                try { $text = $reader.ReadToEnd() } finally { $reader.Close() }
            }
            catch { }
            if ($text -match '"code"\s*:\s*"GAME_NOT_FOUND"') { return "notfound" }
            return "retry:404"
        }
        if ($status -eq 400 -and (Get-QuestarrErrorBody $_) -match 'cannot end in the future') {
            # A clock a few minutes ahead of the server's passes by itself; a
            # stamp far ahead (a bad clock when it was recorded) does not, and
            # would block every session queued behind it.
            # Judged against the SERVER's clock (the Date header of its answer):
            # a client clock that is itself far ahead cannot vouch for itself.
            $end = [DateTime]::MinValue
            $serverNow = [DateTime]::MinValue
            $dateHeader = if ($null -ne $response) { [string]$response.Headers["Date"] } else { "" }
            # No usable header (every HTTP server sends one, but a proxy may
            # strip it): fall back to the local clock rather than drop a session
            # that a few minutes of skew would have let through.
            if (-not ($dateHeader -and
                    [DateTime]::TryParse($dateHeader, [Globalization.CultureInfo]::InvariantCulture,
                        [Globalization.DateTimeStyles]::AdjustToUniversal, [ref]$serverNow))) {
                $serverNow = [DateTime]::UtcNow
            }
            if ([DateTime]::TryParse([string]$Entry.endedAt, [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::AdjustToUniversal, [ref]$end) -and
                $end -le $serverNow.AddHours(1)) {
                return "retry:400"
            }
            return "skipped"
        }
        if ($status -ge 400 -and $status -lt 500 -and $status -notin 401, 403, 408, 429) {
            return "skipped"
        }
        return "retry:$status"
    }
}

<#
    Titles the server could not match on IGDB, cached by Playnite game id so
    later syncs do not pay the lookup again. The value is the title that was
    tried: a cached miss only stands while the Playnite title stays the same,
    so correcting a mistyped name reaches IGDB again on the next sync. The
    whole cache also expires a week after its last write.
    An older build wrote a plain array of ids; those entries carry no title
    and keep their original skip-unconditionally behaviour.
#>
function Read-QuestarrImportSkipList {
    param([Parameter(Mandatory)] [string] $DataDir)

    $path = Join-Path $DataDir "import-skip.json"
    if (-not (Test-Path $path)) { return @{} }
    try {
        # Cached misses expire a week after the file was last written, so a
        # lookup that failed because IGDB was unreachable or not yet
        # configured is retried instead of being remembered forever.
        $age = [DateTime]::UtcNow - (Get-Item -LiteralPath $path).LastWriteTimeUtc
        if ($age.TotalDays -gt 7) { return @{} }
        $raw = Get-Content -Path $path -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -eq $raw) { return @{} }
        $map = @{}
        if ($raw -is [System.Array]) {
            foreach ($id in @($raw)) {
                if ($id) { $map[[string]$id] = $null }
            }
            return $map
        }
        foreach ($p in $raw.PSObject.Properties) {
            # A JSON null value (a legacy entry with no recorded title) stays
            # null so it keeps its skip-unconditionally behaviour.
            $map[$p.Name] = if ($null -eq $p.Value) { $null } else { [string]$p.Value }
        }
        return $map
    }
    catch {
        return @{}
    }
}

function Write-QuestarrImportSkipList {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        $Map
    )

    if (-not (Test-Path $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }
    $path = Join-Path $DataDir "import-skip.json"
    $temp = "$path.tmp"
    ConvertTo-Json -InputObject $Map -Depth 3 | Set-Content -Path $temp -Encoding UTF8
    if (Test-Path $path) {
        [System.IO.File]::Replace($temp, $path, [NullString]::Value)
    }
    else {
        Move-Item -Path $temp -Destination $path
    }
}

<#
    The one recurring push. Pure: everything it touches arrives in $Work, so
    it runs identically on the menu thread, a hook thread, or a background
    runspace. Sections, in order:

    1. reconcile the library, then import everything Questarr does not know
       yet as owned games -- the first run backfills the whole library, later
       runs only pick up new games; IGDB-unmatchable titles are cached (with
       the title that was tried) and skipped afterwards,
    2. drain queued play sessions -- after the import, so a session waiting
       for a missing game gets its game first, and before the totals, because
       a store total sent while a session is still queued would count it
       twice,
    3. play statuses, matched by Questarr game id when the id is known,
    4. GOG/Epic play time totals -- deferred while sessions are still queued,
       since Questarr dedupes actual sessions against each other but not
       against store-total estimates, and held back for games played within
       the last 15 minutes while their session is still landing.

    Each section is independent: one failing never hides the results of the
    others; every successful batch updates the report immediately, so a later
    failure never erases earlier results.
#>
function Invoke-QuestarrSyncCore {
    param(
        [Parameter(Mandatory)] $Work,
        # The run's lock token: when given, a run whose lock expired and was
        # replaced stops sending (older values must not overwrite newer ones).
        [string] $LockToken = ""
    )

    $Config = $Work.Config
    $DataDir = $Work.DataDir

    $report = @{
        Games           = 0
        Known           = 0
        NewlyAdded      = 0
        ImportExisting  = 0
        NotMatched      = 0
        StatusEntries   = 0
        Updated         = 0
        Unchanged       = 0
        StatusSkipped   = 0
        StatusUnmatched = 0
        SessionsSent    = 0
        SessionsDropped = 0
        SessionsRetained = 0
        Totals          = @{}
        TotalsDeferred  = 0
        Achievements    = $null
        AchievementCandidates = [int]$Work.AchievementCandidates
        Excluded        = [int]$Work.Excluded
        HeldTotals      = [int]$Work.HeldTotals
        LeftOut         = (New-Object System.Collections.ArrayList)
        LeftOutDropped  = 0
        Errors          = (New-Object System.Collections.ArrayList)
    }

    # Playnite game id -> Questarr game id, learned from the reconciliation
    # and import responses; the status section uses it to match by the exact
    # game instead of a title an edition suffix could throw off.
    $gameIds = @{}
    # Playnite ids whose IGDB miss is confirmed (fresh or cached): the queue
    # drain only drops a GAME_NOT_FOUND session for these.
    # Nothing fills this on purpose: an IGDB miss may just mean the lookup was
    # unavailable, so a queued session is only ever dropped by age.
    $confirmedMissing = @{}
    $queueRemaining = 0
    $queueUnknown = $false

    # 1. reconcile, then import what is missing.
    try {
        $entries = $Work.SyncEntries
        $report.Games = $entries.Count

        $byId = @{}
        foreach ($e in $entries) { $byId[[string]$e.externalId] = $e }

        $missingIds = New-Object System.Collections.ArrayList
        if ($entries.Count -gt 0) {
            $size = 500
            for ($offset = 0; $offset -lt $entries.Count; $offset += $size) {
                $take = [Math]::Min($size, $entries.Count - $offset)
                $batch = @($entries.GetRange($offset, $take))
                $response = Invoke-QuestarrApi -Config $Config -Path "/library/sync" -Method "Post" -Body @{
                    games                = $batch
                    markInstalledAsOwned = $false
                }
                $report.Known += @($response.matched).Count
                foreach ($m in @($response.matched)) {
                    if ($m.externalId -and $m.gameId) {
                        $gameIds[[string]$m.externalId] = [string]$m.gameId
                    }
                }
                foreach ($u in @($response.unmatched)) {
                    if ($u.externalId) { [void]$missingIds.Add([string]$u.externalId) }
                }
            }
        }

        if ($missingIds.Count -gt 0) {
            $skip = Read-QuestarrImportSkipList -DataDir $DataDir
            $toImport = New-Object System.Collections.ArrayList
            foreach ($id in $missingIds) {
                $source = $byId[$id]
                if (-not $source) { continue }
                if ($skip.ContainsKey($id)) {
                    # A cached miss stands only while the Playnite title is
                    # unchanged: a corrected title reaches IGDB again.
                    $cachedTitle = $skip[$id]
                    if ($null -eq $cachedTitle -or $cachedTitle -eq $source.title) {
                        $report.NotMatched += 1
                        Add-QuestarrLeftOut -Report $report -Section "library import" -Results @(@{ result = "not_found"; title = $source.title })
                        continue
                    }
                }
                [void]$toImport.Add($source)
            }

            if ($toImport.Count -gt 0) {
                $notFoundIds = New-Object System.Collections.ArrayList
                $size = 25
                for ($offset = 0; $offset -lt $toImport.Count; $offset += $size) {
                    $take = [Math]::Min($size, $toImport.Count - $offset)
                    $batch = @($toImport.GetRange($offset, $take))
                    if ($batch.Count -eq 0) { continue }
                    $response = Invoke-QuestarrApi -Config $Config -Path "/library/import" -Method "Post" `
                        -Body @{ games = $batch } -TimeoutSec 300
                    # Published immediately: a later batch failing must not
                    # erase the games an earlier batch already added.
                    $report.NewlyAdded += [int]$response.added
                    $report.ImportExisting += [int]$response.existing
                    $report.NotMatched += [int]$response.notFound
                    Add-QuestarrLeftOut -Report $report -Section "library import" -Results $response.results
                    foreach ($r in @($response.results)) {
                        if ($r.externalId -and $r.gameId) {
                            $gameIds[[string]$r.externalId] = [string]$r.gameId
                        }
                        if ($r.result -eq "not_found" -and $r.externalId) {
                            [void]$notFoundIds.Add([string]$r.externalId)
                        }
                    }
                }
                if ($notFoundIds.Count -gt 0) {
                    # When nothing at all matched in a sizeable batch, IGDB is
                    # most likely unavailable or not configured yet: do not
                    # remember that as a per-title miss.
                    $totalMiss = ($notFoundIds.Count -eq $toImport.Count -and $toImport.Count -ge 5)
                    if ($totalMiss) {
                        [void]$report.Errors.Add("library import: no title matched on IGDB; not cached (is IGDB configured on the server?)")
                    }
                    else {
                        foreach ($id in $notFoundIds) {
                            $source = $byId[$id]
                            $skip[$id] = if ($source) { [string]$source.title } else { "" }
                        }
                        Write-QuestarrImportSkipList -DataDir $DataDir -Map $skip
                    }
                }
            }
        }
    }
    catch {
        [void]$report.Errors.Add("library import: $(Get-QuestarrErrorMessage $_)")
    }

    # 2. queued play sessions, AFTER the import: a session waiting for a game
    #    Questarr did not know gets its game imported first, so a
    #    GAME_NOT_FOUND response only drops a session the import genuinely
    #    could not resolve. The drain still runs before the store totals.
    try {
        $drain = Invoke-QuestarrQueueDrain -Config $Config -DataDir $DataDir `
            -GameIdByExternalId $gameIds -ConfirmedMissingIds $confirmedMissing
        $report.SessionsSent = $drain.Sent
        $report.SessionsDropped = $drain.Dropped
        $report.SessionsRetained = $drain.Retained
        $queueRemaining = $drain.Remaining
        $queueUnknown = [bool]$drain.Unknown
        if ($queueUnknown) {
            [void]$report.Errors.Add("play sessions: the queue was busy, left untouched until the next sync")
        }
        elseif ($drain.RetryReason) {
            [void]$report.Errors.Add("play sessions: upload paused (HTTP $($drain.RetryReason)), will retry")
        }
    }
    catch {
        # The queue state is unknown: do not read it again here, keep going
        # with the status section and hold the totals back.
        [void]$report.Errors.Add("play sessions: $(Get-QuestarrErrorMessage $_)")
        $queueUnknown = $true
    }

    # 3. play status, matched by Questarr game id whenever one is known.
    try {
        $statuses = $Work.StatusEntries
        $report.StatusEntries = $statuses.Count
        if ($statuses.Count -gt 0) {
            $size = 500
            for ($offset = 0; $offset -lt $statuses.Count; $offset += $size) {
                $take = [Math]::Min($size, $statuses.Count - $offset)
                $batch = @($statuses.GetRange($offset, $take) | ForEach-Object {
                    $gid = $gameIds[[string]$_.externalId]
                    if ($gid) {
                        $copy = $_.Clone()
                        $copy.gameId = $gid
                        $copy
                    }
                    else { $_ }
                })
                if ($LockToken -and -not (Test-QuestarrSyncOwned -DataDir $DataDir -Token $LockToken)) {
                    throw "this sync no longer holds the sync lock (a newer run replaced it)"
                }
                $response = Invoke-QuestarrApi -Config $Config -Path "/play-status" -Method "Post" -Body @{
                    games         = $batch
                    promoteWanted = $false
                } -TimeoutSec 300
                $report.Updated += [int]$response.updated
                $report.Unchanged += [int]$response.unchanged
                $report.StatusSkipped += [int]$response.skipped
                $report.StatusUnmatched += [int]$response.unmatched
                Add-QuestarrLeftOut -Report $report -Section "play status" -Results $response.results
            }
        }
    }
    catch {
        [void]$report.Errors.Add("play status: $(Get-QuestarrErrorMessage $_)")
    }

    # 4. store play time totals, unless sessions are still waiting: Questarr
    #    dedupes actual sessions against each other but not against these
    #    estimates, so sending a total while its session is queued would count
    #    that play time twice once the session lands.
    #    The queue is counted again right before the gate, under the lock:
    #    a session the stop hook queued while the statuses were going out
    #    must also defer the totals.
    # Held back per game: a queued session can only be counted twice against
    # the total of its own game, so one retained session for an unrelated
    # title must not block every other total. An unreadable queue (or an
    # entry with no game id) holds everything back.
    $queuedIds = if ($queueUnknown) { $null } else { Get-QuestarrQueuedExternalIds -DataDir $DataDir }
    if ($queueUnknown -or $null -eq $queuedIds -or $queuedIds.ContainsKey("")) {
        $report.TotalsDeferred = [Math]::Max(1, $queueRemaining)
    }
    else {
        foreach ($store in @(@{ label = "GOG"; entries = $Work.GogTotals },
                              @{ label = "Epic"; entries = $Work.EpicTotals })) {
            try {
                $sendable = New-Object System.Collections.ArrayList
                foreach ($entry in @($store.entries)) {
                    if ($queuedIds.ContainsKey([string]$entry.externalId)) { $report.TotalsDeferred += 1 }
                    else { [void]$sendable.Add($entry) }
                }
                $store.entries = $sendable
                if ($store.entries.Count -gt 0) {
                    $report.Totals[$store.label] = @{
                        Imported  = 0
                        Unchanged = 0
                        Skipped   = 0
                        Unmatched = 0
                        Minutes   = 0
                    }
                    $size = 500
                    for ($offset = 0; $offset -lt $store.entries.Count; $offset += $size) {
                        $take = [Math]::Min($size, $store.entries.Count - $offset)
                        $batch = @($store.entries.GetRange($offset, $take) | ForEach-Object {
                            $gid = $gameIds[[string]$_.externalId]
                            if ($gid) {
                                $copy = $_.Clone()
                                $copy.gameId = $gid
                                $copy
                            }
                            else { $_ }
                        })
                        if ($LockToken -and -not (Test-QuestarrSyncOwned -DataDir $DataDir -Token $LockToken)) {
                            throw "this sync no longer holds the sync lock (a newer run replaced it)"
                        }
                        $response = Invoke-QuestarrApi -Config $Config -Path "/play-time-totals" -Method "Post" -Body @{
                            games = $batch
                        } -TimeoutSec 300
                        $t = $report.Totals[$store.label]
                        $t.Imported += [int]$response.imported
                        $t.Unchanged += [int]$response.unchanged
                        $t.Skipped += [int]$response.skipped
                        $t.Unmatched += [int]$response.unmatched
                        $t.Minutes += [int]$response.minutesAdded
                        Add-QuestarrLeftOut -Report $report -Section "$($store.label) play time" -Results $response.results
                    }
                }
            }
            catch {
                [void]$report.Errors.Add("$($store.label) play time: $(Get-QuestarrErrorMessage $_)")
            }
        }
    }

    # Achievement totals do not depend on the play queue: a total counts
    # unlocked achievements, never play time, so nothing can be counted twice.
    try {
        if (@($Work.AchievementEntries).Count -gt 0) {
            $a = @{ Updated = 0; Unchanged = 0; Unmatched = 0; NewUnlocks = 0 }
            $report.Achievements = $a
            $all = @($Work.AchievementEntries)
            $size = 500
            for ($offset = 0; $offset -lt $all.Count; $offset += $size) {
                $take = [Math]::Min($size, $all.Count - $offset)
                $batch = @($all[$offset..($offset + $take - 1)] | ForEach-Object {
                    $gid = $gameIds[[string]$_.externalId]
                    if ($gid) {
                        $copy = $_.Clone()
                        $copy.gameId = $gid
                        $copy
                    }
                    else { $_ }
                })
                if ($LockToken -and -not (Test-QuestarrSyncOwned -DataDir $DataDir -Token $LockToken)) {
                    throw "this sync no longer holds the sync lock (a newer run replaced it)"
                }
                $response = Invoke-QuestarrApi -Config $Config -Path "/achievements" -Method "Post" -Body @{
                    games = $batch
                } -TimeoutSec 300
                $a.Updated += [int]$response.updated
                $a.Unchanged += [int]$response.unchanged
                $a.Unmatched += [int]$response.unmatched
                $a.NewUnlocks += [int]$response.newUnlocks
            }
        }
    }
    catch {
        [void]$report.Errors.Add("achievements: $(Get-QuestarrErrorMessage $_)")
    }

    return [PSCustomObject]$report
}

<#
    Remembers a game the server did not act on, with the server's reason, so
    the log can say which games were left alone and why. The notification only
    carries counts. Capped: a sync of thousands of games must not flood the log.
#>
function Add-QuestarrLeftOut {
    param(
        [Parameter(Mandatory)] $Report,
        [Parameter(Mandatory)] [string] $Section,
        $Results
    )

    foreach ($result in @($Results)) {
        $outcome = [string]$result.result
        if ($outcome -notin @("skipped", "unmatched", "not_found")) { continue }
        if ($Report.LeftOut.Count -ge 200) {
            $Report.LeftOutDropped += 1
            continue
        }
        $why = switch ([string]$result.reason) {
            "manual_status"  { "status set by hand in Questarr" }
            "downloading"    { "still downloading in Questarr" }
            "wanted"         { "still wanted in Questarr" }
            "unknown_status" { "Playnite completion status Questarr does not know" }
            "timer_running"  { "play timer running in Questarr" }
            ""               { if ($outcome -eq "skipped") { "skipped" } else { "not in Questarr" } }
            default          { [string]$result.reason }
        }
        if ($outcome -eq "not_found") { $why = "no IGDB match" }
        [void]$Report.LeftOut.Add(("{0}: {1} - {2}" -f $Section, [string]$result.title, $why))
    }
}

<#
    One line per game the sync left alone (see Add-QuestarrLeftOut), for the log.
#>
function Get-QuestarrSyncDetails {
    param([Parameter(Mandatory)] $Report)

    $lines = New-Object System.Collections.ArrayList
    foreach ($line in $Report.LeftOut) { [void]$lines.Add([string]$line) }
    if ($Report.LeftOutDropped -gt 0) {
        [void]$lines.Add("... and $($Report.LeftOutDropped) more not listed")
    }
    return $lines
}

<#
    One summary line for notifications and logs.
#>
function Get-QuestarrSyncSummary {
    param([Parameter(Mandatory)] $Report)

    $parts = New-Object System.Collections.ArrayList
    [void]$parts.Add(("{0} games: {1} known, {2} newly owned, {3} no IGDB match" -f `
            $Report.Games, $Report.Known, $Report.NewlyAdded, $Report.NotMatched))
    if ($Report.Excluded -gt 0) {
        [void]$parts.Add("$($Report.Excluded) excluded (overlong or symbol-only titles)")
    }
    if ($Report.StatusEntries -gt 0) {
        [void]$parts.Add(("play status: {0} updated" -f $Report.Updated))
    }
    if ($Report.HeldTotals -gt 0) {
        [void]$parts.Add("$($Report.HeldTotals) play-time totals held back (played in the last 15 min, sent next sync)")
    }
    # Totals that went out are reported even when other games' totals were held back.
    foreach ($label in @("GOG", "Epic")) {
        if ($Report.Totals.ContainsKey($label)) {
            $t = $Report.Totals[$label]
            $hours = [Math]::Round($t.Minutes / 60, 1)
            [void]$parts.Add(("{0} play time: {1} imported ({2} h)" -f $label, $t.Imported, $hours))
        }
    }
    if ($null -ne $Report.Achievements) {
        [void]$parts.Add(("achievements: {0} updated ({1} new unlocks)" -f `
                $Report.Achievements.Updated, $Report.Achievements.NewUnlocks))
    }
    elseif ($Report.AchievementCandidates -gt 0) {
        [void]$parts.Add(("achievements: no SuccessStory data found for {0} GOG/Epic game(s)" -f `
                $Report.AchievementCandidates))
    }
    if ($Report.TotalsDeferred -gt 0) {
        [void]$parts.Add(("GOG/Epic play time deferred for {0} game(s) with a session still queued (or the queue is busy)" -f $Report.TotalsDeferred))
    }
    if ($Report.SessionsSent -gt 0) {
        [void]$parts.Add("sessions sent: $($Report.SessionsSent)")
    }
    if ($Report.SessionsDropped -gt 0) {
        [void]$parts.Add("sessions dropped (no matching game): $($Report.SessionsDropped)")
    }
    if ($Report.SessionsRetained -gt 0) {
        [void]$parts.Add("sessions kept for a later import (game not in Questarr yet): $($Report.SessionsRetained)")
    }
    if ($Report.Errors.Count -gt 0) {
        [void]$parts.Add("failed: " + ($Report.Errors -join "; "))
    }
    return ($parts -join "; ")
}

# -- Background execution -----------------------------------------------------

<#
    A fresh lock file means a background sync is running; a lock older than
    15 minutes is ignored so a crashed run cannot jam future syncs. The file
    carries a per-run token, so a slow first run never deletes a second run's
    lock when it finally finishes.
#>
function Test-QuestarrSyncOwned {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        [Parameter(Mandatory)] [string] $Token
    )

    try {
        $lock = Join-Path $DataDir "sync.lock"
        if (-not (Test-Path $lock)) { return $false }
        return [System.IO.File]::ReadAllText($lock).StartsWith($Token + "|")
    }
    catch { return $false }
}

function Test-QuestarrSyncLock {
    param([Parameter(Mandatory)] [string] $DataDir)

    $lock = Join-Path $DataDir "sync.lock"
    if (-not (Test-Path $lock)) { return $false }
    try {
        $content = [System.IO.File]::ReadAllText($lock)
        $parts = $content -split "\|", 2
        if ($parts.Count -lt 2) { return $false }
        $start = [DateTime]::Parse($parts[1], [Globalization.CultureInfo]::InvariantCulture)
        return (([DateTime]::UtcNow - $start.ToUniversalTime()).TotalMinutes -lt 15)
    }
    catch {
        return $false
    }
}

function Remove-QuestarrSyncLock {
    param(
        [Parameter(Mandatory)] [string] $DataDir,
        [Parameter(Mandatory)] [string] $Token
    )

    $guard = $null
    $held = $false
    try {
        $guard = New-Object System.Threading.Mutex($false, "Global\PlayniteQuestarrSyncLock")
        $held = Wait-QuestarrQueueMutex $guard 5
        # A timed-out wait grants no ownership: leave the lock (it expires on
        # its own) rather than risk deleting a replacement.
        if (-not $held) { return }
        $lockPath = Join-Path $DataDir "sync.lock"
        if (-not (Test-Path $lockPath)) { return }
        $current = [System.IO.File]::ReadAllText($lockPath)
        # Only the owner removes the lock: a long-running first sync must not
        # delete a lock that a later run has already replaced. The compare
        # and the delete happen under the same guard that start-up holds, so
        # a replacement cannot land between them.
        if ($current.StartsWith($Token + "|")) {
            Remove-Item -LiteralPath $lockPath -Force
        }
    }
    catch { }
    finally {
        if ($held) { try { $guard.ReleaseMutex() } catch { } }
        if ($null -ne $guard) { $guard.Dispose() }
    }
}

<#
    The background script. It runs in a bare runspace: no Playnite ambient
    variables, so everything it needs arrives as arguments, including the
    module path (as data, so an install path containing an apostrophe cannot
    break the generated script text).
#>
function Get-QuestarrBackgroundScript {
    return @"
param(`$Api, `$Logger, `$Config, `$DataDir, `$ModulePath, `$Token)
`$ErrorActionPreference = 'Continue'
try {
    Import-Module -Name `$ModulePath -DisableNameChecking
    `$work = New-QuestarrSyncWork -Api `$Api -Config `$Config -DataDir `$DataDir
    `$report = Invoke-QuestarrSyncCore -Work `$work -LockToken `$Token
    `$summary = Get-QuestarrSyncSummary -Report `$report
    `$Logger.Info("Questarr: background sync done: " + `$summary)
    foreach (`$detail in @(Get-QuestarrSyncDetails -Report `$report)) { `$Logger.Info("Questarr: left alone - " + `$detail) }
    try {
        `$Api.Notifications.Remove('questarr-sync-running') | Out-Null
        `$msg = New-Object -TypeName Playnite.SDK.NotificationMessage -ArgumentList @('questarr-sync-done', ('Questarr sync: ' + `$summary), [Playnite.SDK.NotificationType]::Info)
        `$Api.Notifications.Add(`$msg)
    }
    catch {
        `$Logger.Error("Questarr: could not post the completion notification: " + `$_.Exception.Message)
    }
}
catch {
    try { `$Logger.Error("Questarr: background sync failed: " + `$_.Exception.Message) } catch { }
    try {
        `$Api.Notifications.Remove('questarr-sync-running') | Out-Null
        `$fail = New-Object -TypeName Playnite.SDK.NotificationMessage -ArgumentList @('questarr-sync-failed', 'Questarr sync failed; see extensions.log for the reason', [Playnite.SDK.NotificationType]::Error)
        `$Api.Notifications.Add(`$fail)
    }
    catch { }
}
finally {
    # Inline on purpose: this must work even when the module never imported.
    try {
        `$guard = New-Object System.Threading.Mutex(`$false, 'Global\PlayniteQuestarrSyncLock')
        `$held = `$false
        try {
            try { `$held = `$guard.WaitOne(5000) } catch [System.Threading.AbandonedMutexException] { `$held = `$true }
            `$lp = Join-Path `$DataDir 'sync.lock'
            if (`$held -and (Test-Path `$lp)) {
                if ([System.IO.File]::ReadAllText(`$lp).StartsWith(`$Token + '|')) { Remove-Item -LiteralPath `$lp -Force }
            }
        }
        finally {
            if (`$held) { try { `$guard.ReleaseMutex() } catch { } }
            `$guard.Dispose()
        }
    }
    catch { }
}
"@
}

<#
    Background workers are kept in an AppDomain slot (module-level variables
    are not reliable when a function is invoked through Playnite's menu
    dispatcher) so a later sync can dispose the runspaces of finished ones.
#>
function Register-QuestarrWorker {
    param($Ps, $Rs, $Async)

    $list = [AppDomain]::CurrentDomain.GetData("QuestarrWorkers")
    if ($null -eq $list) {
        $list = New-Object System.Collections.ArrayList
        [AppDomain]::CurrentDomain.SetData("QuestarrWorkers", $list)
    }
    [void]$list.Add(@{ Ps = $Ps; Rs = $Rs; Async = $Async })
}

# True while a background worker started by this Playnite session is still
# running, however old its lock file has become (the lock expiry is only crash
# recovery and must not release a live worker's connection guard).
function Test-QuestarrWorkerRunning {
    $list = [AppDomain]::CurrentDomain.GetData("QuestarrWorkers")
    if ($null -eq $list) { return $false }
    foreach ($w in @($list.ToArray())) {
        if (-not $w.Async.IsCompleted) { return $true }
    }
    return $false
}

function Clear-QuestarrFinishedWorkers {
    $list = [AppDomain]::CurrentDomain.GetData("QuestarrWorkers")
    if ($null -eq $list) { return }
    foreach ($w in @($list.ToArray())) {
        if ($w.Async.IsCompleted) {
            try { $w.Ps.EndInvoke($w.Async) | Out-Null } catch { }
            try { $w.Ps.Dispose() } catch { }
            try { $w.Rs.Dispose() } catch { }
            $list.Remove($w)
        }
    }
}

<#
    Fires the sync in a background runspace and returns immediately, so
    Playnite's UI never blocks. The completion summary arrives as a Playnite
    notification and in extensions.log.
#>
function Start-QuestarrBackgroundSync {
    param(
        [Parameter(Mandatory)] $Api,
        [Parameter(Mandatory)] $Logger,
        [Parameter(Mandatory)] $Config,
        [Parameter(Mandatory)] [string] $ModulePath,
        [Parameter(Mandatory)] [string] $DataDir
    )

    if (-not (Test-Path $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }

    # Release the runspaces of syncs that already finished.
    try { Clear-QuestarrFinishedWorkers } catch { }

    # Check-and-write of the lock under one guard, so two requests arriving
    # together cannot both start a worker.
    $token = [Guid]::NewGuid().ToString()
    $guard = New-Object System.Threading.Mutex($false, "Global\PlayniteQuestarrSyncLock")
    $held = $false
    try {
        $held = Wait-QuestarrQueueMutex $guard 5
        if (-not $held) {
            $Logger.Info("Questarr: could not take the sync guard, skipping this request")
            return
        }
        if (Test-QuestarrSyncLock -DataDir $DataDir) {
            $Logger.Info("Questarr: a background sync is already running, skipping this request")
            return
        }
        [System.IO.File]::WriteAllText((Join-Path $DataDir "sync.lock"), "$token|$([DateTime]::UtcNow.ToString('o'))")
    }
    finally {
        if ($held) { $guard.ReleaseMutex() }
        $guard.Dispose()
    }

    try {
        # A previous run's terminal notifications must not sit beside (or
        # block, Playnite ignores an Add with an id still present) the new one.
        $Api.Notifications.Remove('questarr-sync-done') | Out-Null
        $Api.Notifications.Remove('questarr-sync-failed') | Out-Null
        $running = New-Object -TypeName Playnite.SDK.NotificationMessage -ArgumentList @('questarr-sync-running', 'Questarr sync running in the background...', [Playnite.SDK.NotificationType]::Info)
        $Api.Notifications.Add($running)
    }
    catch {
        $Logger.Error("Questarr: could not post the running notification: " + $_.Exception.Message)
    }

    $rs = $null
    $ps = $null
    try {
        $script = Get-QuestarrBackgroundScript
        # The worker imports the module in its own runspace; on a machine with
        # no execution policy configured that would be refused (Playnite only
        # relaxes the policy for its own runspace), so this one is created
        # with the process-level policy set to Bypass.
        $iss = [System.Management.Automation.Runspaces.InitialSessionState]::CreateDefault()
        try { $iss.ExecutionPolicy = [Microsoft.PowerShell.ExecutionPolicy]::Bypass } catch { }
        $rs = [System.Management.Automation.Runspaces.RunspaceFactory]::CreateRunspace($iss)
        $rs.Open()
        $ps = [System.Management.Automation.PowerShell]::Create()
        $ps.Runspace = $rs
        $null = $ps.AddScript($script)
        $null = $ps.AddArgument($Api)
        $null = $ps.AddArgument($Logger)
        $null = $ps.AddArgument($Config)
        $null = $ps.AddArgument($DataDir)
        $null = $ps.AddArgument($ModulePath)
        $null = $ps.AddArgument($token)
        $async = $ps.BeginInvoke()
        Register-QuestarrWorker -Ps $ps -Rs $rs -Async $async
    }
    catch {
        # The reservation must not outlive a worker that never started.
        $Logger.Error("Questarr: could not launch the background sync: " + $_.Exception.Message)
        if ($null -ne $ps) { try { $ps.Dispose() } catch { } }
        if ($null -ne $rs) { try { $rs.Dispose() } catch { } }
        Remove-QuestarrSyncLock -DataDir $DataDir -Token $token
        try {
            $Api.Notifications.Remove('questarr-sync-running') | Out-Null
            $fail = New-Object -TypeName Playnite.SDK.NotificationMessage -ArgumentList @('questarr-sync-failed', 'Questarr sync could not start; see extensions.log for the reason', [Playnite.SDK.NotificationType]::Error)
            $Api.Notifications.Add($fail)
        }
        catch { }
    }
}

function Invoke-QuestarrLibrarySync {
    param($scriptMainMenuItemActionArgs)

    $config = Get-QuestarrConfigOrWarn
    if ($null -eq $config) { return }

    # Returns immediately; the work runs in a background runspace and the
    # summary arrives as a Playnite notification. Inline execution on this
    # thread blocks Playnite's UI for the whole sync and Windows marks the
    # app "Not Responding" after ~5 seconds, which is exactly the freeze
    # this avoids.
    #
    # The paths are resolved here, in the ambient runspace, and handed to the
    # background script: $PSScriptRoot is the module's own directory (next to
    # Playnite.exe in a portable install), and the data directory is wherever
    # this extension's data lives, so neither path is guessed from %APPDATA%.
    $modulePath = Join-Path $PSScriptRoot "Questarr.psm1"
    if (-not (Test-Path $modulePath)) {
        $modulePath = Join-Path $env:APPDATA "Playnite\Extensions\playnite-questarr\Questarr.psm1"
    }
    Start-QuestarrBackgroundSync -Api $PlayniteApi -Logger $__logger -Config $config -ModulePath $modulePath -DataDir $CurrentExtensionDataPath
}

# -- Request a game from the couch --------------------------------------------

function Invoke-QuestarrRequestGame {
    param($scriptGameMenuItemActionArgs)

    $config = Get-QuestarrConfigOrWarn
    if ($null -eq $config) { return }

    $added = New-Object System.Collections.ArrayList
    $already = New-Object System.Collections.ArrayList
    $failed = New-Object System.Collections.ArrayList

    foreach ($game in $scriptGameMenuItemActionArgs.Games) {
        if ([string]::IsNullOrWhiteSpace($game.Name)) { continue }

        try {
            $response = Invoke-QuestarrApi -Config $config -Path "/games/request" -Method "Post" `
                -Body @{ title = $game.Name }
            [void]$added.Add($response.game.title)
        }
        catch {
            $we = Get-QuestarrUnwrappedWebException $_
            $response = if ($we) { $we.Response } else { $null }
            if ($null -ne $response -and [int]$response.StatusCode -eq 409) {
                [void]$already.Add($game.Name)
            }
            else {
                [void]$failed.Add("$($game.Name): $(Get-QuestarrErrorMessage $_)")
            }
        }
    }

    $lines = New-Object System.Collections.ArrayList
    if ($added.Count -gt 0) {
        [void]$lines.Add("Requested on Questarr:`n  " + ($added -join "`n  "))
    }
    if ($already.Count -gt 0) {
        [void]$lines.Add("Already in your Questarr library:`n  " + ($already -join "`n  "))
    }
    if ($failed.Count -gt 0) {
        [void]$lines.Add("Failed:`n  " + ($failed -join "`n  "))
    }

    if ($lines.Count -eq 0) {
        $PlayniteApi.Dialogs.ShowMessage("No games with a usable title were selected.", "Questarr")
        return
    }

    $PlayniteApi.Dialogs.ShowMessage(($lines -join "`n`n"), "Questarr")
}

# -- Playnite lifecycle hooks -------------------------------------------------

<#
    Fired after Playnite finishes updating its library from the store plugins.
    The automatic sync is the same background push as the menu command, with
    the same overlap guard: the event handler itself does no heavy work, so
    the library refresh never stalls.
#>
function OnLibraryUpdated {
    param($eventArgs)

    $config = Get-QuestarrConfig
    if ($null -eq $config) { return }
    if (-not $config.SyncOnLibraryUpdate) { return }

    # Same path resolution as the menu command: the module's own directory and
    # this extension's data directory, both taken from the ambient runspace.
    $modulePath = Join-Path $PSScriptRoot "Questarr.psm1"
    if (-not (Test-Path $modulePath)) {
        $modulePath = Join-Path $env:APPDATA "Playnite\Extensions\playnite-questarr\Questarr.psm1"
    }
    Start-QuestarrBackgroundSync -Api $PlayniteApi -Logger $__logger -Config $config -ModulePath $modulePath -DataDir $CurrentExtensionDataPath
}

<#
    Playnite raises these around every launch. Only the start time needs
    remembering: Playnite itself reports how long the game ran when it stops.
#>
function OnGameStarted {
    param($eventArgs)

    $config = Get-QuestarrConfig
    if ($null -eq $config -or -not $config.TrackPlayTime) { return }

    $playStarts = Get-QuestarrPlayStarts
    $playStarts[$eventArgs.Game.Id.ToString()] = [DateTime]::UtcNow

    # Mark the game "in flight" until OnGameStopped replaces the marker with
    # the real stop time: Playnite adds the session to its play-time total
    # before the stop hook runs, so a sync reading the library in that gap
    # must still see the game as busy. Save-QuestarrRecentStop falls back to a
    # lock-free per-game file when the queue lock is busy, so the hold survives.
    $saved = Save-QuestarrRecentStop -DataDir $CurrentExtensionDataPath `
        -Key $eventArgs.Game.Id.ToString() -Time ([DateTime]::UtcNow.AddHours(24))
    if (-not $saved.Saved) {
        $__logger.Error("Questarr: could not mark the game in flight: $($saved.Error)")
    }
    elseif ($saved.Fallback) {
        $__logger.Warn("Questarr: queue lock busy, in-flight marker kept in the fallback file")
    }
}

function OnGameStopped {
    param($eventArgs)

    $config = Get-QuestarrConfig
    if ($null -eq $config) { return }

    $game = $eventArgs.Game
    $key = $game.Id.ToString()
    $endedAt = [DateTime]::UtcNow

    $startedAt = $null
    if ($eventArgs.ElapsedSeconds -gt 0) {
        $startedAt = $endedAt.AddSeconds(-[double]$eventArgs.ElapsedSeconds)
    }
    $playStarts = Get-QuestarrPlayStarts
    if ($null -eq $startedAt -and $playStarts.ContainsKey($key)) {
        $startedAt = $playStarts[$key]
    }
    $playStarts.Remove($key)

    # Persist the stop time FIRST (before the session is queued), so the totals
    # hold-back has it as early as possible. It relies on it because Playnite only
    # stamps LastActivity when a game starts, so the window must be keyed on
    # a timestamp the extension writes itself.
    $saved = Save-QuestarrRecentStop -DataDir $CurrentExtensionDataPath -Key $key -Time ([DateTime]::UtcNow)
    if (-not $saved.Saved) {
        $__logger.Error("Questarr: could not record the stop time: $($saved.Error)")
    }
    elseif ($saved.Fallback) {
        $__logger.Warn("Questarr: queue lock busy, stop time kept in the fallback file")
    }

    # Tracking may have been switched off while the game ran: the launch-time
    # marker is replaced above, but no session is queued.
    if (-not $config.TrackPlayTime) { return }

    if ($null -ne $startedAt -and -not [string]::IsNullOrWhiteSpace($game.Name)) {
        # Quickly closed launches are noise, and the server caps a session at 24 hours.
        $seconds = ($endedAt - $startedAt).TotalSeconds
        if ($seconds -ge 60 -and $seconds -le 24 * 60 * 60) {
            $entry = [PSCustomObject]@{
                title      = $game.Name
                externalId = $game.Id.ToString()
                steamAppId = Get-QuestarrSteamAppId $game
                startedAt  = Format-QuestarrUtc $startedAt
                endedAt    = Format-QuestarrUtc $endedAt
            }
            # Queue first, then drain: a crash or a dead server never loses
            # the session. Both sides share the queue mutex, so a sync
            # running in the background cannot clobber this entry.
            try {
                $queued = Add-QuestarrQueuedSession -DataDir $CurrentExtensionDataPath -Entry $entry
                if (-not $queued) {
                    $__logger.Error("Questarr: could not take the queue lock to save the play session")
                    return
                }
            }
            catch {
                $__logger.Error("Questarr: could not queue the play session: $($_.Exception.Message)")
                return
            }
        }
    }

    try {
        $drain = Invoke-QuestarrQueueDrain -Config $config -DataDir $CurrentExtensionDataPath
        if ($drain.RetryReason) {
            $__logger.Info("Questarr: play session upload paused (HTTP $($drain.RetryReason)), $($drain.Remaining) session(s) stay queued")
        }
        elseif ($drain.Unknown) {
            $__logger.Info("Questarr: the session queue was busy, left for the next attempt")
        }
    }
    catch {
        $__logger.Error("Questarr: play session upload failed: $($_.Exception.Message)")
    }
}

<#
    Playnite is the one place sessions are recorded while Questarr may be
    unreachable (a laptop away from home), so retry what is still waiting at
    startup.
#>
function OnApplicationStarted {
    param($eventArgs)

    $config = Get-QuestarrConfig
    if ($null -eq $config -or -not $config.TrackPlayTime) { return }

    # No game can be running at startup: an "in flight" marker left by a crash
    # would hold that game's play-time total back for a day.
    try { Clear-QuestarrInFlightStops -DataDir $CurrentExtensionDataPath } catch { }

    try {
        $drain = Invoke-QuestarrQueueDrain -Config $config -DataDir $CurrentExtensionDataPath
        if ($drain.RetryReason) {
            $__logger.Info("Questarr: play session upload paused (HTTP $($drain.RetryReason)), $($drain.Remaining) session(s) stay queued")
        }
        elseif ($drain.Unknown) {
            $__logger.Info("Questarr: the session queue was busy, left for the next attempt")
        }
    }
    catch {
        $__logger.Error("Questarr: play session upload failed: $($_.Exception.Message)")
    }
}
