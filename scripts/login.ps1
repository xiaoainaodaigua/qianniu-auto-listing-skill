[CmdletBinding()]
param(
  [ValidateSet('Start','Resume','Check')][string]$Action='Start',
  [ValidateRange(0,2147483647)][int]$SpaceId=0,
  [string]$ExpectedStore='',
  [string]$ProfileFile='',
  [switch]$NoAutoLogin
)
$ErrorActionPreference='Stop'
$totalClock=[Diagnostics.Stopwatch]::StartNew()
$commandTiming=[ordered]@{}
$OutputEncoding=[System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=$OutputEncoding

$skillRoot=Split-Path -Parent $PSScriptRoot
$runtime=[IO.Path]::GetFullPath((Join-Path $skillRoot 'runtime'))
$checkpoint=[IO.Path]::GetFullPath((Join-Path $runtime 'login-state.json'))

function Assert-StateBoundary {
  foreach($p in @($skillRoot,$PSScriptRoot,$runtime,$checkpoint)){
    if((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){
      throw '运行目录或检查点出现目录联接，已停止'
    }
  }
}
Assert-StateBoundary

$resolvedProfile=if(-not [string]::IsNullOrWhiteSpace($ProfileFile)){(Resolve-Path -LiteralPath $ProfileFile).Path}else{Join-Path $skillRoot 'config\store-profile.json'}
$state=$null
if(Test-Path -LiteralPath $checkpoint){
  $state=Get-Content -LiteralPath $checkpoint -Raw -Encoding utf8 | ConvertFrom-Json
  if($state.schemaVersion -ne 1 -or [int]$state.spaceId -le 0 -or -not $state.taskName -or -not $state.expectedStore){
    throw '检查点格式不完整；保留文件，未操作浏览器'
  }
}
$explicit=$PSBoundParameters.ContainsKey('SpaceId') -and $SpaceId -gt 0
if(-not $explicit -and $state){$SpaceId=[int]$state.spaceId}
if(-not $ExpectedStore){
  if($state -and (-not $explicit -or $SpaceId -eq $state.spaceId)){$ExpectedStore=$state.expectedStore}
  elseif(Test-Path -LiteralPath $resolvedProfile -PathType Leaf){
    $ExpectedStore=(Get-Content -LiteralPath $resolvedProfile -Raw -Encoding utf8 | ConvertFrom-Json).store
  }
}
if([string]::IsNullOrWhiteSpace($ExpectedStore)){throw '请提供 -ExpectedStore 或先配置 config/store-profile.json 中的 store'}

# Pending manual control is respected before making any browser call.
if($state -and $state.handoff -and $Action -ne 'Resume' -and (-not $explicit -or $SpaceId -eq $state.spaceId)){
  [pscustomobject]@{status='awaiting_user';code='USER_CONTROL_PENDING';spaceId=$state.spaceId;handoff=$true;productModified=$false} | ConvertTo-Json
  return
}
if($Action -ne 'Start' -and $SpaceId -le 0){throw '请指定已有窗口编号，或先运行 Start'}
$priorPasswordAttempt=[bool]($state -and $SpaceId -eq $state.spaceId -and
  ($state.passwordAttempted -eq $true -or $state.code -eq 'LOGIN_RESULT_UNCONFIRMED'))
$commandTiming.prepareMs=$totalClock.ElapsedMilliseconds

$pwshCmd=Get-Command pwsh -ErrorAction SilentlyContinue | Select-Object -First 1
$credHost=if($pwshCmd){$pwshCmd.Source}else{(Get-Command powershell -ErrorAction Stop | Select-Object -First 1).Source}

$u=([uri]([IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'login.mjs')))).AbsoluteUri
$envelope=@{
  action=$Action
  spaceId=$SpaceId
  expectedStore=$ExpectedStore
  explicitSpace=[bool]$explicit
  autoCredentials=(-not $NoAutoLogin)
  priorPasswordAttempt=$priorPasswordAttempt
  credentialHost=$credHost
  expectedTaskName=if($state -and -not $explicit){$state.taskName}else{''}
} | ConvertTo-Json -Compress
$encoded=[uri]::EscapeDataString($envelope)
$js="const m=await import('$u');const v=await m.cli({listTaskSpaces,taskSpace,claimTaskSpace,takeOverTaskSpace},JSON.parse(decodeURIComponent('$encoded')));console.log('QNLOGIN '+JSON.stringify(v));"
$stageClock=[Diagnostics.Stopwatch]::StartNew()
$out=@(& ego-browser nodejs -e $js 2>&1)
$commandTiming.egoMs=$stageClock.ElapsedMilliseconds
$exitCode=$LASTEXITCODE
$line=$out | ForEach-Object {[string]$_} | Where-Object {$_ -like 'QNLOGIN *'} | Select-Object -Last 1
if($exitCode -ne 0 -or -not $line){throw 'Ego 登录阶段未返回完整结果；已停止，不重复执行'}
$result=$line.Substring(8) | ConvertFrom-Json

$stageClock.Restart()
if($result.spaceId -and $result.code -ne 'CHECKPOINT_SPACE_CHANGED'){
  Assert-StateBoundary
  [IO.Directory]::CreateDirectory($runtime) | Out-Null
  $passwordAttempted=[bool]($result.status -ne 'ready' -and
    ($result.loginAttempted -eq $true -or ($priorPasswordAttempt -and $result.spaceId -eq $SpaceId)))
  $safe=[ordered]@{schemaVersion=1;spaceId=$result.spaceId;taskName=$result.taskName;expectedStore=$ExpectedStore;status=$result.status;code=$result.code;handoff=[bool]$result.handoff;checkedAt=$result.checkedAt;passwordAttempted=$passwordAttempted}
  $tmp=[IO.Path]::GetFullPath((Join-Path $runtime ('login-state.'+[guid]::NewGuid().ToString('N')+'.tmp')))
  if([IO.Path]::GetDirectoryName($tmp) -ne $runtime){throw '检查点临时路径越界'}
  [IO.File]::WriteAllText($tmp,($safe | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
  [IO.File]::Move($tmp,$checkpoint,$true)
}
$commandTiming.checkpointMs=$stageClock.ElapsedMilliseconds
$stageClock.Restart()

if($result.status -eq 'ready' -and -not $result.handoff){
  $args=[uri]::EscapeDataString((@{spaceId=$result.spaceId;expectedStore=$ExpectedStore;taskName=$result.taskName}|ConvertTo-Json -Compress))
  $last="const m=await import('$u');console.log('QNFINISH '+JSON.stringify(await m.finishLogin({listTaskSpaces,taskSpace},JSON.parse(decodeURIComponent('$args')))));"
  $done=@(& ego-browser nodejs -e $last 2>&1)
  if($LASTEXITCODE -ne 0){throw '登录已核验，但窗口控制状态有变化；保留现场'}
}
$commandTiming.finishMs=$stageClock.ElapsedMilliseconds
$result | Add-Member -NotePropertyName commandTimingMs -NotePropertyValue $commandTiming -Force
$result | Add-Member -NotePropertyName commandElapsedMs -NotePropertyValue $totalClock.ElapsedMilliseconds -Force
$result | ConvertTo-Json -Depth 8
if($result.status -eq 'error'){throw '登录测试出现浏览器错误；现场已保留'}
