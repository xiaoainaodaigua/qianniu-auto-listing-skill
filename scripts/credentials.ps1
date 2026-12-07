[CmdletBinding()]
param(
  [ValidateSet('Setup','Status','ReadPipe','SelfTest')][string]$Action='Setup',
  [ValidateSet('qianniu','erp321')][string]$Service='qianniu',
  [string]$Scope='',
  [string]$ProfileFile='',
  [string]$Target=''
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if($Action -eq 'ReadPipe' -and -not [Console]::IsOutputRedirected){throw 'Internal pipe only'}
if(-not ('QianniuSkill.Vault' -as [type])){Add-Type -Path (Join-Path $PSScriptRoot 'wincred.cs')}

function Get-ServiceTarget([string]$Svc,[string]$Scp){
  $prefix=if($Svc -eq 'erp321'){'QianniuSkill.Erp321:'}else{'QianniuSkill.Qianniu:'}
  $sha=[Security.Cryptography.SHA256]::Create()
  try{
    $hash=$sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Scp.Trim()))
    $hex=($hash|ForEach-Object {$_.ToString('x2')}) -join ''
    return $prefix+$hex.Substring(0,32)
  }finally{$sha.Dispose()}
}

function Resolve-DefaultScope([string]$Svc,[string]$ExplicitScope,[string]$CfgPath){
  if(-not [string]::IsNullOrWhiteSpace($ExplicitScope)){return $ExplicitScope.Trim()}
  $skillRoot=Split-Path -Parent $PSScriptRoot
  $path=if(-not [string]::IsNullOrWhiteSpace($CfgPath)){$CfgPath}else{Join-Path $skillRoot 'config\store-profile.json'}
  if(!(Test-Path -LiteralPath $path -PathType Leaf)){
    throw "Profile not found for default scope: $path"
  }
  $profile=Get-Content -LiteralPath $path -Raw -Encoding utf8|ConvertFrom-Json
  if($Svc -eq 'erp321'){
    if(-not $profile.erp -or [string]::IsNullOrWhiteSpace($profile.erp.warehouse)){throw 'erp.warehouse missing in store-profile.json'}
    return [string]$profile.erp.warehouse.Trim()
  }
  if([string]::IsNullOrWhiteSpace($profile.store)){throw 'store missing in store-profile.json'}
  return [string]$profile.store.Trim()
}

if($Action -eq 'SelfTest'){
  $key='QianniuSkill.Test:'+([guid]::NewGuid().ToString('N'))
  $secure=ConvertTo-SecureString 'offline-only-test-value' -AsPlainText -Force
  $value=$null
  try{
    [QianniuSkill.Vault]::Write($key,'synthetic-test-account',$secure)
    $value=[QianniuSkill.Vault]::Read($key)
    if($value.Username -ne 'synthetic-test-account' -or $value.Password -ne 'offline-only-test-value'){throw 'Vault self-test mismatch'}
  }finally{
    if($value){$value.Password=$null;$value.Username=$null};$secure.Dispose()
    [QianniuSkill.Vault]::DeleteTest($key)
  }
  if([QianniuSkill.Vault]::Exists($key)){throw 'Vault self-test cleanup failed'}
  @{status='pass';test='native-vault-write-read-delete';userCredentialsRead=$false;syntheticRecordRemoved=$true}|ConvertTo-Json -Compress
  return
}

if($Action -eq 'ReadPipe'){
  if($Target -notmatch '^QianniuSkill\.(Qianniu|Erp321):[a-f0-9]{32}$'){throw 'Invalid credential target'}
  $value=$null;$json=$null
  try{
    $value=[QianniuSkill.Vault]::Read($Target)
    if(-not $value){[Console]::Out.Write('{"available":false,"code":"CREDENTIAL_NOT_ENROLLED"}');return}
    # The parent Node process captures this anonymous pipe; never print it in tool/chat output.
    $json=@{available=$true;username=$value.Username;password=$value.Password}|ConvertTo-Json -Compress
    [Console]::Out.Write($json)
  }finally{if($value){$value.Password=$null;$value.Username=$null};$json=$null}
  return
}

$resolvedScope=Resolve-DefaultScope $Service $Scope $ProfileFile
if([string]::IsNullOrWhiteSpace($resolvedScope)){throw 'Scope missing'}
$key=Get-ServiceTarget $Service $resolvedScope
$exists=[QianniuSkill.Vault]::Exists($key)

if($Action -eq 'Status'){
  @{service=$Service;scope=$resolvedScope;enrolled=$exists;target=$key}|ConvertTo-Json -Compress
  return
}

$svcLabel=if($Service -eq 'erp321'){'聚水潭 ERP321'}else{'千牛'}
try{$Host.UI.RawUI.WindowTitle="$svcLabel 登录凭据录入（仅本机）"}catch{}
Write-Host ("服务：$svcLabel | 作用域：$resolvedScope")
Write-Host '请只在此本机窗口输入账号密码。密码输入时不显示，也不要粘贴到聊天。'
if($exists){$ok=Read-Host '此作用域已有凭据。要更新请输入 YES，其他输入取消';if($ok -cne 'YES'){Write-Host '已保留原凭据';return}}
$username=Read-Host '登录账号'
if([string]::IsNullOrWhiteSpace($username)){Write-Host '未录入账号，已退出';return}
$password=Read-Host '登录密码' -AsSecureString
try{
  if($password.Length -eq 0){Write-Host '未录入密码，已退出';return}
  [QianniuSkill.Vault]::Write($key,$username.Trim(),$password)
  if(-not [QianniuSkill.Vault]::Exists($key)){throw 'Credential write not confirmed'}
  Write-Host '凭据已保存到当前 Windows 用户的本机凭据库。可关闭此窗口，并回复「已录入」。'
}finally{$password.Dispose();$password=$null;$username=$null}
