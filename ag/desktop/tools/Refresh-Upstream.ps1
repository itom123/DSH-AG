param()
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$expected = @{
    origin = 'https://github.com/itom123/DSH-AG.git'
    upstream = 'https://github.com/deepseek-ai/deepseek-harness.git'
}
$previousPrompt = $env:GIT_TERMINAL_PROMPT
try {
    $env:GIT_TERMINAL_PROMPT = '0'
    foreach ($remote in @('origin', 'upstream')) {
        $actual = & git -C $repo remote get-url $remote
        if ($LASTEXITCODE -ne 0 -or $actual -ne $expected[$remote]) { throw "Unexpected remote $remote" }
        & git -C $repo -c credential.helper= -c core.hooksPath=NUL fetch --no-tags --no-write-fetch-head $remote "refs/heads/master:refs/remotes/$remote/master"
        if ($LASTEXITCODE -ne 0) { throw "Fetch failed for $remote; reconcile divergence without force" }
    }
    $fork = & git -C $repo rev-parse refs/remotes/origin/master
    if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve fork ref' }
    $official = & git -C $repo rev-parse refs/remotes/upstream/master
    if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve official ref' }
    [ordered]@{
        observedAtUtc = [DateTime]::UtcNow.ToString('o')
        fork = $fork
        official = $official
        equal = ($fork -eq $official)
        next = 'Review both full commits with upstream_sync.py review. No merge, checkout, install, build or push was performed.'
    } | ConvertTo-Json
} finally {
    $env:GIT_TERMINAL_PROMPT = $previousPrompt
}
