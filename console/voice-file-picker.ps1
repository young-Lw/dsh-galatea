param([Parameter(Mandatory)][ValidateSet('files','folder','python')][string]$Kind)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
if ($Kind -eq 'folder') {
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = 'Choose a local folder'
  $dialog.ShowNewFolderButton = $false
} else {
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.CheckFileExists = $true
  $dialog.Multiselect = $Kind -eq 'files'
  if ($Kind -eq 'python') { $dialog.Filter = 'Python|python.exe' }
  else { $dialog.Filter = 'Audio|*.wav;*.mp3;*.flac' }
}
try {
  $chosen = @()
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    if ($Kind -eq 'folder') { $chosen = @($dialog.SelectedPath) }
    else { $chosen = @($dialog.FileNames) }
  }
  [Console]::Write((ConvertTo-Json -Compress -InputObject @{paths=$chosen}))
} finally { $dialog.Dispose(); $owner.Dispose() }
