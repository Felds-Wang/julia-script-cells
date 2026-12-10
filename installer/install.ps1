[CmdletBinding()]
param(
    [string]$JuliaPath
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed (exit $LASTEXITCODE): $Program"
    }
}

function Find-Julia {
    $julia = Get-Command julia.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($julia) { return $julia.Source }

    $locations = @(
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links\julia.exe",
        "$env:USERPROFILE\.juliaup\bin\julia.exe",
        "$env:LOCALAPPDATA\Programs\Julia*\bin\julia.exe",
        "$env:ProgramFiles\Julia*\bin\julia.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Julialang.Julia_*\julia*\bin\julia.exe"
    )
    $installed = Get-Item -Path $locations -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($installed) { return $installed.FullName }
}

$code = (Get-Command code.cmd -ErrorAction SilentlyContinue).Source
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (!$code -or !$node) {
    throw 'Install VS Code and Node.js, then open a new PowerShell with code.cmd and node.exe in PATH.'
}

$vsix = Join-Path $PSScriptRoot 'julia-script-cells-1.4.2.vsix'
$expectedHash = '24f03940f5919f27a8bedaf7fd5a66f1bda40e2790dc0b9e05f8bc2c6002f2a9'
if ((Get-FileHash -LiteralPath $vsix -Algorithm SHA256).Hash -ne $expectedHash) {
    throw 'VSIX checksum mismatch.'
}

$config = Join-Path $PSScriptRoot 'config.cjs'
$argvFile = Join-Path $env:USERPROFILE '.vscode\argv.json'
$settingsFile = Join-Path $env:APPDATA 'Code\User\settings.json'
Invoke-Checked $node @($config, 'check', $argvFile, $settingsFile)

if ($JuliaPath) {
    $julia = (Get-Item -LiteralPath $JuliaPath).FullName
} else {
    $configured = Invoke-Checked $node @($config, 'julia-path', $argvFile, $settingsFile)
    if ($configured -and (Test-Path -LiteralPath $configured -PathType Leaf)) {
        $julia = (Get-Item -LiteralPath $configured).FullName
    } else {
        $julia = Find-Julia
    }
    if (!$julia) {
        $winget = (Get-Command winget.exe -ErrorAction SilentlyContinue).Source
        if (!$winget) { throw 'Install Julia from julialang.org/downloads or specify -JuliaPath.' }
        Invoke-Checked $winget @(
            'install', '--id', 'Julialang.Julia', '--exact', '--source', 'winget',
            '--silent', '--disable-interactivity', '--accept-source-agreements', '--accept-package-agreements'
        )
        $julia = Find-Julia
    }
}
if (!$julia) { throw 'Julia could not be located. Run this installer again with -JuliaPath.' }
Invoke-Checked $julia @('--version')

$installed = @(Invoke-Checked $code @('--list-extensions', '--show-versions'))
if (-not ($installed -match '^julialang\.language-julia@')) {
    Invoke-Checked $code @('--install-extension', 'julialang.language-julia')
}
$local = $installed -match '^local\.julia-script-cells@'
if ($local -and ([version]($local[0] -split '@')[-1] -gt [version]'1.4.2')) {
    Write-Output "Keeping installed $($local[0])."
} elseif ($installed -notcontains 'local.julia-script-cells@1.4.2') {
    Invoke-Checked $code @('--install-extension', $vsix, '--force')
}

Invoke-Checked $node @($config, 'apply', $argvFile, $settingsFile, $julia)
Invoke-Checked $code @('--list-extensions', '--show-versions') |
    Where-Object { $_ -match '^(julialang\.language-julia|local\.julia-script-cells)@' }
Write-Output 'Installation complete. Fully exit and reopen VS Code, then open a .jl file.'
