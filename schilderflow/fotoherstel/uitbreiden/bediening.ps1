param([ValidateSet('setup','start','stop')][string]$Actie='start')
$ErrorActionPreference='Stop'
$endpoint='http://127.0.0.1:8768'
function Status {try {Invoke-RestMethod -Uri "$endpoint/api/health" -TimeoutSec 2} catch {return $null}}
function PythonPad {
 foreach($naam in @('python','python3')){$gevonden=Get-Command $naam -ErrorAction SilentlyContinue;if($gevonden){return $gevonden.Source}}
 throw 'Geen Python gevonden. Gebruik Python 3.11 of nieuwer.'
}
try {
 if($Actie -eq 'setup'){& (PythonPad) (Join-Path $PSScriptRoot 'voorbereiden.py');if($LASTEXITCODE -ne 0){throw 'Voorbereiding niet afgerond.'};exit 0}
 $status=Status
 if($status -and $status.app -ne 'schilderflow-uitbreidhulp-v1'){throw 'Poort 8768 is van een andere dienst. Die blijft ongemoeid.'}
 if($Actie -eq 'stop'){if($status){Invoke-RestMethod -Uri "$endpoint/api/stop" -Method Post -Headers @{'X-SF-Token'=$status.token}|Out-Null;Write-Output 'Uitbreidhulp gestopt.'}else{Write-Output 'Uitbreidhulp draait niet.'};exit 0}
 if($status -and $status.ready){Write-Output 'Uitbreidhulp draait al. Gebruik Verbinding controleren.';exit 0}
 $runtime=Join-Path $PSScriptRoot '.runtime'
 if(!(Test-Path -LiteralPath $runtime)){throw 'Gebruik eerst Uitbreidhulp voorbereiden.bat.'}
 $proces=Start-Process -FilePath (PythonPad) -ArgumentList @(('"'+(Join-Path $PSScriptRoot 'hulp.py')+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime 'hulp.log') -RedirectStandardError (Join-Path $runtime 'hulp-fout.log')
 for($i=0;$i -lt 50;$i++){Start-Sleep -Milliseconds 200;$status=Status;if($status -and $status.app -eq 'schilderflow-uitbreidhulp-v1' -and $status.ready){Write-Output 'Uitbreidhulp gereed. Gebruik Verbinding controleren.';exit 0};if($proces.HasExited){break}}
 if(Test-Path -LiteralPath (Join-Path $runtime 'hulp-fout.log')){Get-Content -LiteralPath (Join-Path $runtime 'hulp-fout.log')}
 throw 'Uitbreidhulp start niet. Controleer de voorbereiding. Sluit geen onbekende dienst af.'
} catch {Write-Output $_.Exception.Message;exit 1}
