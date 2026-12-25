param(
    # 可按需传入参数，或设置同名环境变量。Jdk 默认读取 JAVA_HOME。
    [string]$Jdk = $(if ($env:JAVA_HOME) { $env:JAVA_HOME } else { $env:ANDROID_JDK }),
    [string]$BuildTools = $env:ANDROID_BUILD_TOOLS,
    [string]$AndroidJar = $env:ANDROID_JAR
)

$ErrorActionPreference = 'Stop'
if (-not $Jdk -or -not $BuildTools -or -not $AndroidJar) {
    throw '请指定 JDK 21、Android Build-Tools 和 Android 平台 android.jar 的路径（参数或环境变量 JAVA_HOME / ANDROID_BUILD_TOOLS / ANDROID_JAR）。'
}
$android = $PSScriptRoot
$scratch = Join-Path $android 'build'
$classes = Join-Path $scratch 'classes'
$dex = Join-Path $scratch 'dex'
$signing = Join-Path $android 'signing'
New-Item -ItemType Directory -Force -Path $classes, $dex, $signing | Out-Null

function Invoke-BuildTool($exe, [string[]]$toolArgs) {
    & $exe @toolArgs
    if ($LASTEXITCODE -ne 0) { throw "Failed: $exe (exit $LASTEXITCODE)" }
}

$compiled = Join-Path $scratch 'resources.zip'
$base = Join-Path $scratch 'base.apk'
$aligned = Join-Path $scratch 'aligned.apk'
$aapt2 = Join-Path $BuildTools 'aapt2.exe'
Invoke-BuildTool $aapt2 @('compile', '--dir', (Join-Path $android 'res'), '-o', $compiled)
Invoke-BuildTool $aapt2 @('link', '-o', $base, '-I', $AndroidJar,
    '--manifest', (Join-Path $android 'AndroidManifest.xml'), $compiled)

$javac = Join-Path $Jdk 'bin\javac.exe'
$java = Join-Path $Jdk 'bin\java.exe'
$jar = Join-Path $Jdk 'bin\jar.exe'
Invoke-BuildTool $javac @('--release', '11', '-encoding', 'UTF-8',
    '-classpath', $AndroidJar, '-d', $classes, (Join-Path $android 'MainActivity.java'))
$bytecode = @(Get-ChildItem -LiteralPath $classes -Recurse -Filter '*.class' | ForEach-Object FullName)
Invoke-BuildTool $java (@('-cp', (Join-Path $BuildTools 'lib\d8.jar'), 'com.android.tools.r8.D8',
    '--release', '--min-api', '26', '--lib', $AndroidJar, '--output', $dex) + $bytecode)
Invoke-BuildTool $jar @('uf', $base, '-C', $dex, 'classes.dex')
Invoke-BuildTool (Join-Path $BuildTools 'zipalign.exe') @('-f', '4', $base, $aligned)

$keytool = Join-Path $Jdk 'bin\keytool.exe'
$key = Join-Path $signing 'landrop.p12'
$secretFile = Join-Path $signing 'landrop.secret'
if (!(Test-Path -LiteralPath $secretFile)) {
    $secret = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
    Set-Content -LiteralPath $secretFile -Value $secret -Encoding ascii -NoNewline
}
$env:LANDROP_APK_SIGN_PASSWORD = (Get-Content -LiteralPath $secretFile -Raw).Trim()
try {
    if (!(Test-Path -LiteralPath $key)) {
        Invoke-BuildTool $keytool @('-genkeypair', '-keystore', $key, '-storetype', 'PKCS12',
            '-storepass:env', 'LANDROP_APK_SIGN_PASSWORD', '-alias', 'landrop', '-keyalg', 'RSA',
            '-keysize', '2048', '-validity', '9125', '-dname', 'CN=LanDrop Mobile')
    }
    $apk = Join-Path $android 'lan-drop.apk'
    $signer = Join-Path $BuildTools 'lib\apksigner.jar'
    Invoke-BuildTool $java @('-jar', $signer, 'sign', '--ks', $key,
        '--ks-pass', 'env:LANDROP_APK_SIGN_PASSWORD', '--ks-key-alias', 'landrop',
        '--v4-signing-enabled', 'false', '--out', $apk, $aligned)
    Invoke-BuildTool $java @('-jar', $signer, 'verify', '--verbose', $apk)
    Get-Item -LiteralPath $apk | Select-Object FullName, Length, LastWriteTime
} finally {
    Remove-Item Env:LANDROP_APK_SIGN_PASSWORD -ErrorAction SilentlyContinue
}
