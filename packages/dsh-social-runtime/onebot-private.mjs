import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export const connectionPath=adminRoot=>path.join(adminRoot,'onebot-private','onebot-connection.json');
// Fixed maintenance operation, never exposed as an agent tool. The path is
// passed as environment data, not interpolated into PowerShell source.
const WINDOWS_ACL=String.raw`
$ErrorActionPreference='Stop'
# The console can inherit the module search path of PowerShell 7. Load the
# security cmdlets shipped with the Windows PowerShell process we started.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$dir=[Environment]::GetEnvironmentVariable('SOCIAL_ONEBOT_PRIVATE_DIRECTORY')
$item=Get-Item -LiteralPath $dir -Force
if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid private directory'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')
$current=Get-Acl -LiteralPath $dir
$rules=@($current.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
$owner=$current.GetOwner([Security.Principal.SecurityIdentifier]).Value
$exact=$current.AreAccessRulesProtected -and $owner -eq $sid.Value -and $rules.Count -eq $allowed.Count
foreach($rule in $rules){if($rule.IdentityReference.Value -notin $allowed -or $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl' -or $rule.InheritanceFlags -ne 'ContainerInherit, ObjectInherit' -or $rule.PropagationFlags -ne 'None'){$exact=$false}}
if($exact){exit 0}
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner($sid)
foreach($value in $allowed){$principal=[Security.Principal.SecurityIdentifier]::new($value);$rule=[Security.AccessControl.FileSystemAccessRule]::new($principal,'FullControl','ContainerInherit,ObjectInherit','None','Allow');$acl.AddAccessRule($rule)}
Set-Acl -LiteralPath $dir -AclObject $acl
$check=Get-Acl -LiteralPath $dir
if(-not $check.AreAccessRulesProtected){throw 'Private ACL not protected'}
foreach($rule in $check.Access){$who=$rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value;if($who -notin $allowed -or $rule.AccessControlType -ne 'Allow'){throw 'Unexpected private ACL'}}
`;
export function ensureOneBotPrivateDirectory(adminRoot) {
  return ensureConnectionDirectory(adminRoot,'onebot-private');
}
export function ensureConnectionDirectory(adminRoot,name) {
  if(!['onebot-private','weixin-private'].includes(name))throw Error('PRIVATE_DIRECTORY_INVALID');
  const admin=path.resolve(adminRoot),dir=path.join(admin,name);
  if(!path.isAbsolute(adminRoot)||fs.realpathSync.native(admin).toLowerCase()!==admin.toLowerCase())throw Error('ONEBOT_PRIVATE_DIRECTORY_INVALID');
  if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
  const st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(dir).toLowerCase()!==dir.toLowerCase())throw Error('ONEBOT_PRIVATE_DIRECTORY_INVALID');
  if(process.platform==='win32'){
    const result=spawnSync(path.join(process.env.SystemRoot??'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',WINDOWS_ACL],{
      env:{...process.env,SOCIAL_ONEBOT_PRIVATE_DIRECTORY:dir},encoding:'utf8',timeout:15000,windowsHide:true,stdio:['ignore','pipe','pipe']});
    if(result.error||result.status!==0)throw Error('ONEBOT_PRIVATE_PERMISSIONS_FAILED');
  }else fs.chmodSync(dir,0o700);
  return dir;
}
