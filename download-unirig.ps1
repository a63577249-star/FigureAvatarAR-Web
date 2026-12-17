param([string]$Destination = (Join-Path $PSScriptRoot '..\unirig-models'))
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$modelNames = @('encoder_q8.onnx','encoder_q8.onnx.data','embed.onnx','decoder_q8.onnx','decoder_q8.onnx.data')
$expectedSizes = @{
    'encoder_q8.onnx' = 223104
    'encoder_q8.onnx.data' = 61261824
    'embed.onnx' = 1093821
    'decoder_q8.onnx' = 497177
    'decoder_q8.onnx.data' = 392474624
}
foreach ($modelName in $modelNames) {
    $targetPath = Join-Path $Destination $modelName
    if ((Test-Path -LiteralPath $targetPath) -and (Get-Item -LiteralPath $targetPath).Length -eq $expectedSizes[$modelName]) { continue }
    $partialPath = "$targetPath.part"
    $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $modelUrl = "https://huggingface.co/cgb/unirig-skeleton-onnx-webgpu/resolve/main/${modelName}?download=true&request=$stamp"
    Write-Output "Downloading $modelName ..."
    & curl.exe --show-error --fail --location --retry 5 --retry-all-errors --connect-timeout 30 --continue-at - --output $partialPath $modelUrl
    $downloadCode = $LASTEXITCODE
    if ($downloadCode -eq 33) {
        # Some CDN responses do not support resuming. Keep the partial file
        # until a complete replacement has been downloaded.
        $partialPath = "$targetPath.fresh"
        $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $modelUrl = "https://huggingface.co/cgb/unirig-skeleton-onnx-webgpu/resolve/main/${modelName}?download=true&request=$stamp"
        & curl.exe --show-error --fail --location --retry 5 --retry-all-errors --connect-timeout 30 --output $partialPath $modelUrl
        $downloadCode = $LASTEXITCODE
    }
    if ($downloadCode -ne 0) { throw "Download failed: $modelName (curl exit $downloadCode). Run again to retry." }
    if ((Get-Item -LiteralPath $partialPath).Length -ne $expectedSizes[$modelName]) { throw "Unexpected file size: $modelName" }
    Move-Item -LiteralPath $partialPath -Destination $targetPath -Force
}
Write-Output "Saved to: $Destination"
