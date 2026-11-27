[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$AdminRoot,
    [string]$NodeExecutable,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion -lt [Version]'5.1') {
    throw 'Run this installer with Windows PowerShell 5.1 (powershell.exe).'
}
$hostName = 'com.dsh_social.browser_share'
$extensionOrigin = 'chrome-extension://hfibhgkjffinijkhejdpjbbpgfgdlkjd/'
$root = Get-Item -LiteralPath $AdminRoot
if (-not $root.PSIsContainer) { throw 'AdminRoot must be an existing directory.' }
$fullRoot = [IO.Path]::GetFullPath($root.FullName)
if ($fullRoot -ne [IO.Path]::GetPathRoot($fullRoot)) { $fullRoot = $fullRoot.TrimEnd('\', '/') }
$normalizedRoot = $fullRoot.ToLowerInvariant()
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $fingerprint = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($normalizedRoot))).Replace('-', '').ToLowerInvariant().Substring(0, 24)
} finally { $sha.Dispose() }

$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$localAppData = [IO.Path]::GetFullPath($env:LOCALAPPDATA)
$privateBase = Join-Path $localAppData 'dsh-social-browser-share'
$privateDir = Join-Path $privateBase $fingerprint
$manifestPath = Join-Path $privateDir ($hostName + '.json')
$pairPath = Join-Path $privateDir 'pairing.json'
$registryPaths = @(
    'Software\Microsoft\Edge\NativeMessagingHosts\' + $hostName
    'Software\Google\Chrome\NativeMessagingHosts\' + $hostName
)
$installedFiles = @('pairing.json', 'host.mjs', 'node-path.txt', 'launcher.exe', ($hostName + '.json'))
$optionalArtwork = @('overlay-portrait.png', 'overlay-wave.png', 'expression-poses.png', 'wry-glints.png', 'idle-play.png', 'idle-play-alt.png')
$bundledArtwork = @('overlay-portrait.png', 'overlay-wave.png', 'expression-poses.png', 'wry-glints.png', 'idle-play.png', 'idle-play-alt.png')
$bundledFiles = @($bundledArtwork | ForEach-Object { 'bundled-' + $_ })
$bundledSource = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\console\assets\bundled-companion'))
$utf8 = [Text.UTF8Encoding]::new($false)

function Assert-PrivateItem([string]$Location, [bool]$Directory) {
    $item = Get-Item -LiteralPath $Location -Force
    if ($item.PSIsContainer -ne $Directory -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected browser-share install file type.'
    }
    $acl = Get-Acl -LiteralPath $Location
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { throw 'Browser-share install has a different owner.' }
    foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($entry.AccessControlType -eq 'Allow' -and $entry.IdentityReference -ne $sid -and $entry.IdentityReference -ne $systemSid) {
            throw 'Browser-share install is accessible to another account.'
        }
    }
}

function Initialize-PrivateDirectory([string]$Location) {
    if (-not (Test-Path -LiteralPath $Location)) {
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($sid)
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($principal in @($sid, $systemSid)) {
            $rule = [Security.AccessControl.FileSystemAccessRule]::new(
                $principal, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'
            )
            $acl.AddAccessRule($rule)
        }
        [void][IO.Directory]::CreateDirectory($Location, $acl)
    }
    Assert-PrivateItem $Location $true
}

function Assert-RegistryOwner($Registry, [string]$KeyPath) {
    $key = $Registry.OpenSubKey($KeyPath)
    if ($null -eq $key) { return }
    try {
        if ($key.GetValue('') -ne $manifestPath -or $key.ValueCount -ne 1 -or $key.SubKeyCount -ne 0) {
            throw 'The native host name already has a different registration.'
        }
    } finally { $key.Dispose() }
}

function Write-InstallText([string]$Filename, [string]$Content) {
    [IO.File]::WriteAllText($Filename, $Content, $utf8)
}

function Write-InstallJson([string]$Filename, [object]$Value) {
    Write-InstallText $Filename ((ConvertTo-Json -InputObject $Value -Depth 4 -Compress) + [Environment]::NewLine)
}

function Assert-ProfileOwner {
    $profileAcl = Get-Acl -LiteralPath $localAppData
    if ($profileAcl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) {
        throw 'Run this installer as the Windows user who owns LOCALAPPDATA and runs the browser and DSH.'
    }
}

foreach ($view in @('Registry32', 'Registry64')) {
    if ($view -eq 'Registry64' -and -not [Environment]::Is64BitOperatingSystem) { continue }
    $registryView = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', $view)
    try {
        foreach ($keyPath in $registryPaths) { Assert-RegistryOwner $registryView $keyPath }
    } finally { $registryView.Dispose() }
}

if (Test-Path -LiteralPath $privateBase) { Assert-PrivateItem $privateBase $true }
if (Test-Path -LiteralPath $privateDir) {
    Assert-PrivateItem $privateDir $true
    foreach ($file in ($installedFiles + $optionalArtwork + $bundledFiles)) {
        $existing = Join-Path $privateDir $file
        if (Test-Path -LiteralPath $existing) { Assert-PrivateItem $existing $false }
    }
}

$registry = [Microsoft.Win32.Registry]::CurrentUser
if ($Uninstall) {
    if (-not $PSCmdlet.ShouldProcess($manifestPath, 'Unregister and remove local browser share host')) { return }
    Assert-ProfileOwner
    foreach ($view in @('Registry32', 'Registry64')) {
        if ($view -eq 'Registry64' -and -not [Environment]::Is64BitOperatingSystem) { continue }
        $registryView = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', $view)
        try {
            foreach ($keyPath in $registryPaths) {
                Assert-RegistryOwner $registryView $keyPath
                $registryView.DeleteSubKey($keyPath, $false)
            }
        } finally { $registryView.Dispose() }
    }
    foreach ($file in ($installedFiles + $optionalArtwork + $bundledFiles)) {
        $existing = Join-Path $privateDir $file
        if (Test-Path -LiteralPath $existing) { Remove-Item -LiteralPath $existing -Force }
    }
    if ((Test-Path -LiteralPath $privateDir) -and -not (Get-ChildItem -LiteralPath $privateDir -Force)) {
        [IO.Directory]::Delete($privateDir)
    }
    Write-Output 'Local browser-share host removed.'
    return
}

if (-not $NodeExecutable) {
    $nodeCommand = Get-Command node.exe -CommandType Application | Select-Object -First 1
    $NodeExecutable = $nodeCommand.Source
}
$node = Get-Item -LiteralPath $NodeExecutable
if ($node.PSIsContainer -or $node.Name -ine 'node.exe') { throw 'Choose an installed node.exe.' }
$version = & $node.FullName --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) {
    throw 'Node.js 22 or newer is required.'
}

if (-not $PSCmdlet.ShouldProcess($manifestPath, 'Install and register local browser share host')) { return }
Assert-ProfileOwner
Initialize-PrivateDirectory $privateBase
Initialize-PrivateDirectory $privateDir
$stage = Join-Path $privateDir ('stage-' + [Guid]::NewGuid().ToString('N'))
Initialize-PrivateDirectory $stage
$changes = [Collections.Generic.List[object]]::new()
$addedKeys = [Collections.Generic.List[string]]::new()
try {
    Add-Type -Path (Join-Path $PSScriptRoot 'launcher.cs') -OutputAssembly (Join-Path $stage 'launcher.exe') -OutputType WindowsApplication
    [IO.File]::Copy((Join-Path $PSScriptRoot 'host.mjs'), (Join-Path $stage 'host.mjs'))
    Write-InstallText (Join-Path $stage 'node-path.txt') $node.FullName
    Write-InstallJson (Join-Path $stage ($hostName + '.json')) @{
        name = $hostName
        description = 'DSH social runtime browser sharing'
        path = Join-Path $privateDir 'launcher.exe'
        type = 'stdio'
        allowed_origins = @($extensionOrigin)
    }
    $files = $installedFiles | Where-Object { $_ -ne 'pairing.json' }
    if (-not (Test-Path -LiteralPath $pairPath)) {
        $bytes = [byte[]]::new(32)
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $token = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
        Write-InstallJson (Join-Path $stage 'pairing.json') @{ token = $token }
        $files += 'pairing.json'
    } else {
        $descriptor = Get-Content -LiteralPath $pairPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($descriptor.token -cnotmatch '^[a-f0-9]{64}$' -or @($descriptor.PSObject.Properties).Count -ne 1) {
            throw 'The existing browser-share pairing descriptor is invalid.'
        }
    }
    # The fixed ZIP-relative exports are the only source of bundled artwork.
    # Personal overlay artwork keeps its established names and its own priority.
    if (Test-Path -LiteralPath (Join-Path $bundledSource 'overlay-portrait.png') -PathType Leaf) {
        foreach ($artFile in $bundledArtwork) {
            $source = Join-Path $bundledSource $artFile
            $item = Get-Item -LiteralPath $source -Force -ErrorAction SilentlyContinue
            if ($null -eq $item) { continue }
            if ($item.PSIsContainer -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 262144) {
                throw 'Unexpected bundled browser-share artwork.'
            }
            $file = 'bundled-' + $artFile
            [IO.File]::Copy($source, (Join-Path $stage $file))
            $files += $file
        }
    }
    foreach ($file in $files) {
        $source = Join-Path $stage $file
        $target = Join-Path $privateDir $file
        $backup = $null
        if (Test-Path -LiteralPath $target) {
            Assert-PrivateItem $target $false
            $backup = Join-Path $stage ($file + '.backup')
            [IO.File]::Replace($source, $target, $backup)
        } else {
            [IO.File]::Move($source, $target)
        }
        $changes.Add(@{ target = $target; backup = $backup })
    }
    foreach ($file in $bundledFiles) {
        if ($files -contains $file) { continue }
        $target = Join-Path $privateDir $file
        if (-not (Test-Path -LiteralPath $target)) { continue }
        Assert-PrivateItem $target $false
        $backup = Join-Path $stage ($file + '.backup')
        [IO.File]::Move($target, $backup)
        $changes.Add(@{ target = $target; backup = $backup; removed = $true })
    }
    foreach ($keyPath in $registryPaths) {
        Assert-RegistryOwner $registry $keyPath
        $key = $registry.OpenSubKey($keyPath)
        if ($null -ne $key) { $key.Dispose(); continue }
        $key = $registry.CreateSubKey($keyPath)
        $addedKeys.Add($keyPath)
        try { $key.SetValue('', $manifestPath, 'String') } finally { $key.Dispose() }
    }
} catch {
    foreach ($keyPath in $addedKeys) { $registry.DeleteSubKey($keyPath, $false) }
    for ($i = $changes.Count - 1; $i -ge 0; $i--) {
        $change = $changes[$i]
        if ($change.removed) { [IO.File]::Move($change.backup, $change.target) }
        elseif ($change.backup) { [IO.File]::Replace($change.backup, $change.target, $null) }
        else { Remove-Item -LiteralPath $change.target -Force }
    }
    throw
} finally {
    foreach ($file in ($installedFiles + $bundledFiles)) {
        foreach ($name in @($file, ($file + '.backup'))) {
            $temp = Join-Path $stage $name
            if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force }
        }
    }
    [IO.Directory]::Delete($stage)
}

Write-Output ('Local browser-share host installed for Chrome and Edge. Manifest: ' + $manifestPath)
