$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.Encoding]::UTF8
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
try {
  Add-Type -AssemblyName System.Security
  $raw=[Console]::In.ReadToEnd()
  if($raw.Length -gt 131072){throw 'limit'}
  $request=$raw | ConvertFrom-Json
  if($request.provider -notin @('qq','netease') -or $request.action -notin @('protect','unprotect')){throw 'operation'}
  $bytes=[Convert]::FromBase64String($request.data)
  if($bytes.Length -gt 65536){throw 'limit'}
  $entropy=[Text.Encoding]::UTF8.GetBytes('dsh-social-runtime.music-account.'+$request.provider)
  if($request.action -eq 'protect'){
    $result=[Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  }else{
    $result=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  }
  [Console]::Out.Write(([Convert]::ToBase64String($result)))
}catch{
  [Console]::Error.Write('MUSIC_VAULT_FAILED')
  exit 1
}finally{
  if($bytes){[Array]::Clear($bytes,0,$bytes.Length)}
  if($result){[Array]::Clear($result,0,$result.Length)}
}
