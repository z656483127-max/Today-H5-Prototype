# Operator stable entry. Keep the deployment implementation in the canonical checkout.
$ErrorActionPreference = 'Stop'
$script = 'D:\todaycap\wt-muse2\scripts\ops\sync-demo.ps1'
if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw 'Canonical sync-demo.ps1 is missing' }
& $script @args
exit $LASTEXITCODE
