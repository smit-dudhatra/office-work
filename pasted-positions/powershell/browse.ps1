# Shows the Windows "Open" dialog for server/browse.js and prints the file chosen as one line of JSON on stdout:
# {"path":"D:\\trades\\positions.xlsx"}, or {"cancelled":true}. Runs in Windows PowerShell 5.1, whose STA thread the
# dialog needs. -Folder is where it starts, -FileName the file selected there.
param([string]$Folder = '', [string]$FileName = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()

$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = 'Choose an Excel file'
$dialog.Filter = 'Spreadsheets (*.xlsx, *.xlsm, *.xlsb, *.xls, *.ods, *.csv, *.tsv, *.txt)|' +
  '*.xlsx;*.xlsm;*.xlsb;*.xls;*.ods;*.csv;*.tsv;*.txt|All files (*.*)|*.*'
$dialog.CheckFileExists = $true
$dialog.Multiselect = $false
if ($Folder) { $dialog.InitialDirectory = $Folder }
if ($FileName) { $dialog.FileName = $FileName }

# The server isn't the program in front, so the dialog would open behind the browser: an invisible always-on-top
# owner keeps it above other windows
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.FormBorderStyle = 'None'
$owner.Opacity = 0
$owner.StartPosition = 'CenterScreen'
$owner.MinimumSize = New-Object System.Drawing.Size(1, 1)
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Show()
$owner.Activate()

try {
  $reply = if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    @{ path = $dialog.FileName }
  } else {
    @{ cancelled = $true }
  }
} finally {
  $owner.Close()
}
# ASCII only, so the console code page doesn't matter
$json = ConvertTo-Json $reply -Compress
[Console]::Out.WriteLine([regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value }))
