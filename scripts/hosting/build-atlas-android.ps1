param(
    [Parameter(Mandatory)][string]$Jdk,
    [Parameter(Mandatory)][string]$AndroidJar,
    [Parameter(Mandatory)][string]$BuildTools
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$source = Join-Path $root 'apps/android'
$work = Join-Path $root '.cache/atlas-android/build'
$resources = Join-Path $work 'res/drawable-nodpi'
$classes = Join-Path $work 'classes'
New-Item -ItemType Directory -Force -Path $resources,$classes | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'apps/web/public/atlas-192.png') -Destination (Join-Path $resources 'atlas.png')

function Invoke-Tool([string]$Executable) {
    & $Executable @args
    if ($LASTEXITCODE -ne 0) { throw "Falhou $(Split-Path -Leaf $Executable) ($LASTEXITCODE)." }
}

$java = Join-Path $Jdk 'bin/java.exe'
$compiled = Join-Path $work 'resources.zip'
$unsigned = Join-Path $work 'unsigned.apk'
$aligned = Join-Path $work 'aligned.apk'
$dex = Join-Path $work 'dex.zip'
$apk = Join-Path $work 'Atlas.apk'
$keyStore = Join-Path $work 'signing.p12'
$protectedPassword = Join-Path $work 'signing.dpapi'
Invoke-Tool (Join-Path $BuildTools 'aapt2.exe') compile --dir (Join-Path $work 'res') -o $compiled
Invoke-Tool (Join-Path $BuildTools 'aapt2.exe') link -I $AndroidJar --manifest (Join-Path $source 'AndroidManifest.xml') -o $unsigned $compiled
Invoke-Tool (Join-Path $Jdk 'bin/javac.exe') -encoding UTF-8 -source 8 -target 8 -bootclasspath $AndroidJar -d $classes (Join-Path $source 'src/pt/atlaslab/launcher/AtlasActivity.java')
$compiledClasses = (Get-ChildItem -LiteralPath (Join-Path $classes 'pt/atlaslab/launcher') -Filter 'AtlasActivity*.class').FullName
Invoke-Tool $java -cp (Join-Path $BuildTools 'lib/d8.jar') com.android.tools.r8.D8 --min-api 26 --lib $AndroidJar --output $dex @compiledClasses
Expand-Archive -LiteralPath $dex -DestinationPath $work -Force
Invoke-Tool (Join-Path $Jdk 'bin/jar.exe') uf $unsigned -C $work classes.dex
Invoke-Tool (Join-Path $BuildTools 'zipalign.exe') -f -p 4 $unsigned $aligned

try {
    if ((Test-Path -LiteralPath $keyStore) -ne (Test-Path -LiteralPath $protectedPassword)) {
        throw 'Recupera o par de ficheiros de assinatura original antes de criar outra versão.'
    }
    if (Test-Path -LiteralPath $keyStore) {
        $secure = Get-Content -LiteralPath $protectedPassword | ConvertTo-SecureString
        $env:ATLAS_ANDROID_SIGNING_PASSWORD = [System.Net.NetworkCredential]::new('', $secure).Password
    } else {
        $env:ATLAS_ANDROID_SIGNING_PASSWORD = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
        ConvertTo-SecureString -String $env:ATLAS_ANDROID_SIGNING_PASSWORD -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content -LiteralPath $protectedPassword
        try {
            Invoke-Tool (Join-Path $Jdk 'bin/keytool.exe') -genkeypair -storetype PKCS12 -keystore $keyStore '-storepass:env' ATLAS_ANDROID_SIGNING_PASSWORD -alias atlas -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Atlas Portfolio Lab'
        } catch {
            if (!(Test-Path -LiteralPath $keyStore)) { Remove-Item -LiteralPath $protectedPassword }
            throw
        }
    }
    Invoke-Tool $java -jar (Join-Path $BuildTools 'lib/apksigner.jar') sign --ks $keyStore --ks-pass env:ATLAS_ANDROID_SIGNING_PASSWORD --ks-key-alias atlas --v4-signing-enabled false --out $apk $aligned
    Invoke-Tool $java -jar (Join-Path $BuildTools 'lib/apksigner.jar') verify --verbose $apk
} finally {
    Remove-Item Env:ATLAS_ANDROID_SIGNING_PASSWORD -ErrorAction SilentlyContinue
}
Write-Output $apk
