# Dot-source:  . C:\Temp\appgw-sbx\sbx-steps.ps1   then run Get-SbxHelp
# Each step runs under a transcript; logs go to C:\Temp\appgw-sbx\logs

$Sbx = @{
    Root   = 'C:\Temp\appgw-sbx'
    Work   = 'C:\Temp\appgw-sbx\work'
    Main   = 'C:\Temp\appgw-sbx\main'
    Branch = 'C:\Temp\appgw-sbx\branch'
    Logs   = 'C:\Temp\appgw-sbx\logs'
    Sub    = ''
    Rg     = 'appgwrepro-sbx-group'
    Kv     = 'appgwrepro-kv-65144'
    Ident  = 'craftrt-appgw-ident-qa-westus2'
}
$env:ARM_SUBSCRIPTION_ID = $Sbx.Sub
New-Item -ItemType Directory -Force $Sbx.Logs | Out-Null

function Invoke-SbxStep {
    param([string]$Name, [scriptblock]$Body)
    $log = Join-Path $Sbx.Logs ('{0}-{1:yyyyMMdd-HHmmss}.log' -f $Name, (Get-Date))
    Start-Transcript -Path $log | Out-Null
    try {
        Write-Host ">>> $Name started $(Get-Date -Format s)" -ForegroundColor Cyan
        & $Body
        Write-Host ">>> $Name OK" -ForegroundColor Green
    }
    catch {
        Write-Host ">>> $Name FAILED: $($_.Exception.Message)" -ForegroundColor Red
    }
    finally {
        Stop-Transcript | Out-Null
        Write-Host "Log: $log"
    }
}

function Invoke-SbxNative {
    param([string]$Exe, [string[]]$ArgList, [int[]]$OkCodes = @(0))
    Write-Host "> $Exe $($ArgList -join ' ')" -ForegroundColor DarkGray
    & $Exe @ArgList
    if ($OkCodes -notcontains $LASTEXITCODE) { throw "$Exe exited with $LASTEXITCODE" }
    return $LASTEXITCODE
}

function Set-SbxTfvars {
    param([string]$SourceDir)
    (Get-Content (Join-Path $SourceDir 'terraform-qa.tfvars') -Raw) `
        -replace 'resource_group_name\s*=\s*"craftrt-qa-group"', "resource_group_name = `"$($Sbx.Rg)`"" `
        -replace 'key_vault_name\s*=\s*"informrt-qa-kv"', "key_vault_name = `"$($Sbx.Kv)`"" |
        Set-Content (Join-Path $Sbx.Work 'sbx.tfvars')
    Select-String (Join-Path $Sbx.Work 'sbx.tfvars') -Pattern 'resource_group_name|key_vault_name' |
        ForEach-Object { $_.Line }
}

function Get-SbxHelp {
    @'
Order:
  1. Initialize-Sbx          work dir from main + local backend + sbx.tfvars (skips if work exists, -Force to redo)
  2. Invoke-SbxInit          terraform init
  3. Deploy-SbxIdentity      apply identity only
  4. Grant-SbxKvAccess       Key Vault access policy for the identity
  5. Deploy-SbxMain          apply main's version (-AutoApprove optional)
  6. Test-SbxMainClean       plan must report no changes
  7. Switch-SbxToBranch      copy branch code over work dir, re-patch tfvars, init
  8. Get-SbxBranchPlan       plan, save plan.txt/plan.json, compare sets
  9. Compare-SbxPlan         re-run only the comparison
 10. Remove-Sbx              delete RG, purge KV, remove folder (asks first)
'@ | Write-Host
}

function Initialize-Sbx {
    param([switch]$Force)
    Invoke-SbxStep 'initialize' {
        if (Test-Path $Sbx.Work) {
            if (-not $Force) { Write-Host 'work dir exists, skipping copy (use -Force to recreate)'; Set-SbxTfvars $Sbx.Main; return }
            Remove-Item $Sbx.Work -Recurse -Force
        }
        Copy-Item $Sbx.Main $Sbx.Work -Recurse
        $override = @(
            'terraform {'
            '  backend "local" {'
            '    path = "C:/Temp/appgw-sbx/work/sbx.tfstate"'
            '  }'
            '}'
        ) -join "`r`n"
        Set-Content (Join-Path $Sbx.Work 'backend_override.tf') $override
        Set-SbxTfvars $Sbx.Main
    }
}

function Invoke-SbxInit {
    Invoke-SbxStep 'init' {
        Push-Location $Sbx.Work
        try { Invoke-SbxNative terraform @('init', '-reconfigure') | Out-Null } finally { Pop-Location }
    }
}

function Deploy-SbxIdentity {
    param([switch]$AutoApprove)
    Invoke-SbxStep 'deploy-identity' {
        Push-Location $Sbx.Work
        try {
            $a = @('apply', '-var-file=sbx.tfvars', '-target=azurerm_user_assigned_identity.appgw_ident')
            if ($AutoApprove) { $a += '-auto-approve' }
            Invoke-SbxNative terraform $a | Out-Null
        } finally { Pop-Location }
    }
}

function Grant-SbxKvAccess {
    Invoke-SbxStep 'grant-kv' {
        $principal = az identity show -g $Sbx.Rg -n $Sbx.Ident --subscription $Sbx.Sub --query principalId -o tsv
        if (-not $principal) { throw 'identity not found, run Deploy-SbxIdentity first' }
        Write-Host "principalId = $principal"
        Invoke-SbxNative az @('keyvault', 'set-policy', '--subscription', $Sbx.Sub, '-n', $Sbx.Kv, '--object-id', $principal,
            '--secret-permissions', 'get', 'list', '--certificate-permissions', 'get', 'list', '-o', 'none') | Out-Null
        az keyvault show --subscription $Sbx.Sub -n $Sbx.Kv --query "properties.accessPolicies[].objectId" -o tsv
    }
}

function Deploy-SbxMain {
    param([switch]$AutoApprove)
    Invoke-SbxStep 'deploy-main' {
        Push-Location $Sbx.Work
        try {
            $a = @('apply', '-var-file=sbx.tfvars')
            if ($AutoApprove) { $a += '-auto-approve' }
            Invoke-SbxNative terraform $a | Out-Null
        } finally { Pop-Location }
    }
}

function Test-SbxMainClean {
    Invoke-SbxStep 'plan-main' {
        Push-Location $Sbx.Work
        try {
            $rc = Invoke-SbxNative terraform @('plan', '-var-file=sbx.tfvars', '-detailed-exitcode') -OkCodes 0, 2
            if ($rc -eq 0) { Write-Host 'CLEAN: main plans with no changes' -ForegroundColor Green }
            else { Write-Host 'NOT CLEAN: main shows changes against its own apply (see log)' -ForegroundColor Yellow }
        } finally { Pop-Location }
    }
}

function Switch-SbxToBranch {
    Invoke-SbxStep 'switch-branch' {
        Copy-Item (Join-Path $Sbx.Branch '*') $Sbx.Work -Recurse -Force
        Set-SbxTfvars $Sbx.Branch
        Push-Location $Sbx.Work
        try { Invoke-SbxNative terraform @('init', '-reconfigure') | Out-Null } finally { Pop-Location }
    }
}

function Compare-SbxSet {
    param([string]$Label, $Before, $After)
    $b = @($Before | Where-Object { $_ })
    $a = @($After | Where-Object { $_ })
    $bn = @($b | ForEach-Object { $_.name })
    $an = @($a | ForEach-Object { $_.name })
    Write-Host "== $Label  before=$($bn.Count) after=$($an.Count)"
    foreach ($n in ($bn | Where-Object { $_ -notin $an })) { Write-Host "  REMOVED: $n" -ForegroundColor Red }
    foreach ($n in ($an | Where-Object { $_ -notin $bn })) { Write-Host "  ADDED:   $n" -ForegroundColor Green }
    foreach ($n in ($bn | Where-Object { $_ -in $an })) {
        $x = $b | Where-Object { $_.name -eq $n } | Select-Object -First 1
        $y = $a | Where-Object { $_.name -eq $n } | Select-Object -First 1
        $props = @($x.PSObject.Properties.Name) + @($y.PSObject.Properties.Name) | Select-Object -Unique
        $diffs = foreach ($p in $props) {
            if ($p -eq 'id' -or $p -like '*_id') { continue }
            $vx = $x.$p; $vy = $y.$p
            if ($vx -is [array] -and $vx.Count -gt 0 -and $vx[0] -is [string]) { $vx = @($vx | Sort-Object) }
            if ($vy -is [array] -and $vy.Count -gt 0 -and $vy[0] -is [string]) { $vy = @($vy | Sort-Object) }
            $jx = ConvertTo-Json -InputObject $vx -Depth 10 -Compress
            $jy = ConvertTo-Json -InputObject $vy -Depth 10 -Compress
            if ($jx -ne $jy) { "    $p : before=$jx  after=$jy" }
        }
        if ($diffs) { Write-Host "  CHANGED: $n" -ForegroundColor Yellow; $diffs | ForEach-Object { Write-Host $_ } }
    }
}

function Compare-SbxPlan {
    Invoke-SbxStep 'compare' {
        $p = Get-Content (Join-Path $Sbx.Work 'plan.json') -Raw | ConvertFrom-Json
        $rc = $p.resource_changes | Where-Object { $_.address -eq 'azurerm_application_gateway.network' }
        if (-not $rc) { Write-Host 'application gateway not in plan changes'; return }
        Write-Host "actions: $($rc.change.actions -join ',')"
        foreach ($set in 'http_listener', 'backend_address_pool', 'backend_http_settings', 'probe', 'request_routing_rule', 'ssl_certificate', 'frontend_port') {
            Compare-SbxSet $set $rc.change.before.$set $rc.change.after.$set
        }
        Write-Host "other resource changes:"
        $p.resource_changes | Where-Object { $_.address -ne 'azurerm_application_gateway.network' -and ($_.change.actions -join ',') -ne 'no-op' } |
            ForEach-Object { Write-Host "  $($_.address): $($_.change.actions -join ',')" }
    }
}

function Get-SbxBranchPlan {
    Invoke-SbxStep 'plan-branch' {
        Push-Location $Sbx.Work
        try {
            Invoke-SbxNative terraform @('plan', '-var-file=sbx.tfvars', '-out=tfplan') | Tee-Object (Join-Path $Sbx.Work 'plan.txt') | Out-Null
            terraform show -json tfplan | Out-File (Join-Path $Sbx.Work 'plan.json') -Encoding utf8
        } finally { Pop-Location }
    }
    Compare-SbxPlan
}

function Remove-Sbx {
    Invoke-SbxStep 'cleanup' {
        $ans = Read-Host "Delete RG $($Sbx.Rg), purge KV $($Sbx.Kv) and remove $($Sbx.Root)? (yes/no)"
        if ($ans -ne 'yes') { Write-Host 'aborted'; return }
        az group delete --subscription $Sbx.Sub -n $Sbx.Rg --yes
        az keyvault purge --subscription $Sbx.Sub -n $Sbx.Kv --location westus2
        Write-Host "Folder $($Sbx.Root) left in place (logs); delete manually when done."
    }
}
