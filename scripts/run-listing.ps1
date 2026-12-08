[CmdletBinding()]
param(
  [Parameter(Mandatory=$false)][string]$ParamsFile='',
  [Parameter(Mandatory=$false)][string]$ProfileFile='',
  [Parameter(Mandatory=$false)][string]$RulesFile='',
  [Parameter(Mandatory=$false)][string]$ResumeRunId='',
  [Parameter(Mandatory=$false)][string]$ReuseUploadFromRunId='',
  [Parameter(Mandatory=$false)][string]$StopAfterStage='',
  [switch]$ValidateOnly
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

$started=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$skillRoot=Split-Path -Parent $PSScriptRoot
$utf=[Text.UTF8Encoding]::new($false)

if([string]::IsNullOrWhiteSpace($ProfileFile)){
  $ProfileFile=Join-Path $skillRoot 'config\store-profile.json'
}
if([string]::IsNullOrWhiteSpace($RulesFile)){
  $defaultRules=Join-Path $skillRoot 'config\rules.json'
  if(Test-Path -LiteralPath $defaultRules -PathType Leaf){
    $RulesFile=$defaultRules
  }
}

$validateArgs=@((Join-Path $PSScriptRoot 'validate-config.mjs'),'--profile',$ProfileFile)
if(-not [string]::IsNullOrWhiteSpace($RulesFile)){ $validateArgs += @('--rules',$RulesFile) }
if(-not [string]::IsNullOrWhiteSpace($ParamsFile)){ $validateArgs += @('--params',$ParamsFile) }

if($ValidateOnly){
  & node @validateArgs
  exit $LASTEXITCODE
}

if([string]::IsNullOrWhiteSpace($ParamsFile)){ throw 'PARAMS_FILE_REQUIRED' }
if(!(Test-Path -LiteralPath $ParamsFile -PathType Leaf)){ throw "PARAMS_FILE_NOT_FOUND:$ParamsFile" }
$ParamsFile=(Resolve-Path -LiteralPath $ParamsFile).Path

& node @validateArgs | Out-Null
if($LASTEXITCODE -ne 0){
  & node @validateArgs
  exit $LASTEXITCODE
}

$entry=Join-Path $PSScriptRoot 'v3-listing-cli.mjs'
$paramsObj=([IO.File]::ReadAllText($ParamsFile,$utf))|ConvertFrom-Json
$qianniuStyle=$paramsObj.qianniuStyle
if([string]::IsNullOrWhiteSpace($qianniuStyle)){ throw 'ENGINE_QIANNIU_STYLE_REQUIRED' }

$runsBase=Join-Path $skillRoot 'runtime\runs'
$screensBase=Join-Path $skillRoot 'runtime\screenshots'
$isResume=(-not [string]::IsNullOrWhiteSpace($ResumeRunId))
$runId=if($isResume){$ResumeRunId.Trim()}else{[guid]::NewGuid().ToString('N').Substring(0,12)}
$runDir=Join-Path $runsBase ("${qianniuStyle}-$runId")
if(-not (Test-Path -LiteralPath $runDir -PathType Container)){
  New-Item -ItemType Directory -Path $runDir -Force | Out-Null
}
if(-not (Test-Path -LiteralPath $screensBase -PathType Container)){
  New-Item -ItemType Directory -Path $screensBase -Force | Out-Null
}

$entryUri=([uri]$entry).AbsoluteUri
$paramsUri=([uri](Resolve-Path -LiteralPath $ParamsFile).Path).AbsoluteUri
$profileUri=([uri](Resolve-Path -LiteralPath $ProfileFile).Path).AbsoluteUri
$rulesArg=if(-not [string]::IsNullOrWhiteSpace($RulesFile) -and (Test-Path -LiteralPath $RulesFile -PathType Leaf)){
  "new URL('$( ([uri](Resolve-Path -LiteralPath $RulesFile).Path).AbsoluteUri )')"
}else{'null'}
$runJs=Join-Path $runDir 'round-01-run.mjs'
$resumeArg=if($isResume){"'$runId'"}else{'null'}
$reuseUploadArg=if(-not [string]::IsNullOrWhiteSpace($ReuseUploadFromRunId)){"'$($ReuseUploadFromRunId.Trim())'"}else{'null'}
$stopArg=if(-not [string]::IsNullOrWhiteSpace($StopAfterStage)){"'$($StopAfterStage.Trim())'"}else{'null'}

[IO.File]::WriteAllText($runJs, @"
import fs from 'node:fs';
const m=await import('$entryUri');
const params=JSON.parse(fs.readFileSync(new URL('$paramsUri'),'utf8'));
params.runId='$runId';
params.resumeRunId=$resumeArg;
params.reuseUploadRunId=$reuseUploadArg;
params.stopAfterStage=$stopArg;
params.profileFile=new URL('$profileUri');
params.rulesFile=$rulesArg;
params.workDir=$($runsBase | ConvertTo-Json -Compress);
params.outputDir=$($screensBase | ConvertTo-Json -Compress);
const receipt=await m.runUniversalListingFromParams({listTaskSpaces,taskSpace},params);
if(!receipt||receipt.savedProduct!==false||receipt.warehouse!==false||receipt.published!==false)process.exitCode=2;
console.log(JSON.stringify({stage:'cliRunnerResult',paused:!!receipt.paused,pausedAfterStage:receipt.pausedAfterStage||null,runId:receipt.runId,spaceId:receipt.spaceId}));
"@, $utf)
$runUri=([uri]$runJs).AbsoluteUri

$oldTls=$env:NODE_TLS_REJECT_UNAUTHORIZED
try {
  $env:NODE_TLS_REJECT_UNAUTHORIZED='1'
  ego-browser nodejs -e "await import('$runUri')"
  if($LASTEXITCODE -ne 0){ exit 2 }

  if(-not [string]::IsNullOrWhiteSpace($StopAfterStage)){
    $cpPath=Join-Path $runDir 'checkpoint.json'
    if(!(Test-Path -LiteralPath $cpPath -PathType Leaf)){ throw 'ENGINE_CHECKPOINT_MISSING' }
    $cp=[IO.File]::ReadAllText($cpPath,$utf)|ConvertFrom-Json
    [ordered]@{
      stage='pausedAtCheckpoint'
      runId=$runId
      totalMs=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$started)
      spaceId=$cp.spaceId
      pausedAfterStage=$cp.pausedAfterStage
      completedStages=$cp.completedStages
      checkpoint=$cpPath
    }|ConvertTo-Json -Compress -Depth 6
    exit 0
  }

  $receiptPath=Join-Path $runDir 'final-receipt.json'
  if(!(Test-Path -LiteralPath $receiptPath -PathType Leaf)){ throw 'ENGINE_RECEIPT_MISSING' }
  $result=[IO.File]::ReadAllText($receiptPath,$utf)|ConvertFrom-Json
  if($result.kind -ne 'universal-listing-preview-v1' -or $result.savedProduct -ne $false -or $result.warehouse -ne $false -or $result.published -ne $false){
    throw 'ENGINE_RECEIPT_INVALID'
  }

  $keepArg=@{id=$result.spaceId;name=$result.spaceName;epoch=$result.epoch;outerId=$result.outerId}|ConvertTo-Json -Compress
  $keepJs=Join-Path $runDir 'round-02-keep.mjs'
  [IO.File]::WriteAllText($keepJs, @"
const x=$keepArg;
const a=(await listTaskSpaces()).filter(v=>v.id===x.id||v.name===x.name);
if(a.length!==1||a[0].id!==x.id||a[0].ownership!=='agent')throw Error('ENGINE_KEEP_CONTROL_REQUIRED');
const t=await taskSpace(x.id),p=t.page('p1');
const same=await p.evaluate(({epoch,outerId})=>performance.timeOrigin===epoch&&location.origin==='https://sell.publish.tmall.com'&&
  location.pathname==='/tmall/publish.htm'&&document.querySelector('#sell-field-outerId input:not([type])')?.value===outerId,{epoch:x.epoch,outerId:x.outerId});
if(!same)throw Error('ENGINE_KEEP_DOCUMENT_CHANGED');
await t.finish({keep:['p1']});
const next=(await listTaskSpaces()).filter(v=>v.id===x.id&&v.name===x.name);
if(next.length!==1||next[0].ownership!=='user')throw Error('ENGINE_KEEP_NOT_CONFIRMED');
console.log(JSON.stringify({stage:'kept',spaceId:x.id,ownership:'user'}));
"@, $utf)
  $keepUri=([uri]$keepJs).AbsoluteUri
  ego-browser nodejs -e "await import('$keepUri')"
  $keepExit=$LASTEXITCODE
  [ordered]@{
    stage='endToEnd'
    runId=$runId
    totalMs=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$started)
    keepConfirmed=($keepExit -eq 0)
    spaceId=$result.spaceId
    skuCount=$result.skuCount
    images=$result.images
    sizeChart=$result.sizeChart
    attributes=$result.attributes
    screenshot=$result.screenshot
    receipt=$receiptPath
  }|ConvertTo-Json -Compress -Depth 6
  if($keepExit -ne 0){ exit 3 }
} finally {
  $env:NODE_TLS_REJECT_UNAUTHORIZED=$oldTls
}
