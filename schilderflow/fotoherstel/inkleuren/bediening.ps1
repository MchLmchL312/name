param([ValidateSet('start','stop','setup')][string]$Actie='start')
$ErrorActionPreference='Stop'
$endpoint='http://127.0.0.1:8767'
function Status {try {Invoke-RestMethod -Uri "$endpoint/api/health" -TimeoutSec 2} catch {return $null}}
function PythonPad {
    foreach($naam in @('python','python3')){$gevonden=Get-Command $naam -ErrorAction SilentlyContinue;if($gevonden){return $gevonden.Source}}
    throw 'Geen Python gevonden. Gebruik Python 3.11 of nieuwer.'
}
try {
    if($Actie -eq 'setup') {& (PythonPad) (Join-Path $PSScriptRoot 'voorbereiden.py');if($LASTEXITCODE -ne 0){throw 'Voorbereiden niet afgerond.'};exit 0}
    $status=Status
    if($status -and $status.app -ne 'schilderflow-inkleurhulp-v1'){throw 'Poort 8767 wordt gebruikt door een andere dienst. Die blijft ongemoeid.'}
    if($Actie -eq 'stop') {if($status){Invoke-RestMethod -Uri "$endpoint/api/stop" -Method Post -Headers @{'X-SF-Token'=$status.token} | Out-Null;Write-Output 'Inkleurhulp gestopt.'}else{Write-Output 'Inkleurhulp draait niet.'};exit 0}
    if($status -and $status.ready){Write-Output 'Inkleurhulp draait al. Klik in Fotoherstel op Verbinding controleren.';exit 0}
    $runtime=Join-Path $PSScriptRoot '.runtime'
    if(-not (Test-Path -LiteralPath $runtime)){throw 'Gebruik eerst Inkleurhulp voorbereiden.bat.'}
    $proces=Start-Process -FilePath (PythonPad) -ArgumentList @(('"'+(Join-Path $PSScriptRoot 'hulp.py')+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime 'hulp.log') -RedirectStandardError (Join-Path $runtime 'hulp-fout.log')
    for($i=0;$i -lt 40;$i++){Start-Sleep -Milliseconds 250;$status=Status;if($status -and $status.app -eq 'schilderflow-inkleurhulp-v1' -and $status.ready){Write-Output 'Inkleurhulp gereed. Klik in Fotoherstel op Verbinding controleren.';exit 0};if($proces.HasExited){break}}
    $log=Join-Path $runtime 'hulp-fout.log'
    if(Test-Path -LiteralPath $log){Get-Content -LiteralPath $log}
    throw 'Inkleurhulp start niet. Controleer de voorbereiding; een bestaande andere dienst blijft ongemoeid.'
} catch {Write-Output $_.Exception.Message;exit 1}
