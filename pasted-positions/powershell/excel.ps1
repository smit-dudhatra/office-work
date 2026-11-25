# Reads a sheet of a workbook that is open in Excel, for server/excel.js. Runs in Windows PowerShell 5.1.
#
# One JSON request per line on stdin, one JSON reply per line on stdout (ASCII only, so the console code page
# doesn't matter):
#   { id, op: 'sheets', path }       -> { id, open: false } | { id, open: true, name, sheets: [{ name, hidden }] }
#   { id, op: 'read', path, sheet, since? }
#                                    -> { id, open: false } | { id, open: true, found: false }
#                                     | { id, open: true, found: true, name, sheet, hash, unchanged: true }
#                                     | { id, open: true, found: true, name, sheet, hash, top, left, xml, cf, cfPartial }
#   any request                      -> { id, busy: true } while Excel refuses calls (a cell is being edited, a dialog
#                                       is open), or { id, error }
#
# `xml` is the sheet's used range as Excel's XML Spreadsheet 2003 (Range.Value(11)): the values as they are now,
# unsaved edits included, with their number formats and fills, in one call. `top` / `left` are the sheet row and
# column (from 1) of its first cell. That export leaves out conditional formatting, so `cf` gives the colour shown by
# every cell that has some, as blocks [row0, col0, row1, col1, 'RRGGBB' or null for none] in sheet rows and columns.
# Excel takes ~20 ms per DisplayFormat call however many cells it covers, so blocks are split only where colours
# differ, the result is reused while the sheet is unchanged, and probing stops after $CF_BUDGET_MS (`cfPartial`).
# `hash` identifies what was read; when it equals `since` (the hash of the caller's last read) and the colours are
# known, the reply is just `unchanged`, so an unchanged sheet isn't sent again.
#
# A workbook counts as open when Excel has registered its path in the Running Object Table, so any Excel window
# counts, and nothing is ever opened or started.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web.Extensions
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class RunningObjects {
  [DllImport("ole32.dll")] static extern int GetRunningObjectTable(int reserved, out IRunningObjectTable rot);
  [DllImport("ole32.dll")] static extern int CreateBindCtx(int reserved, out IBindCtx ctx);

  // The workbook registered under this full path, else the only one whose web address (OneDrive, SharePoint) ends
  // in this file name; null when there is neither.
  public static object Find(string path, string fileName) {
    IRunningObjectTable rot;
    IBindCtx ctx;
    IEnumMoniker monikers;
    if (GetRunningObjectTable(0, out rot) != 0 || CreateBindCtx(0, out ctx) != 0) return null;
    rot.EnumRunning(out monikers);
    IMoniker[] one = new IMoniker[1];
    IMoniker web = null;
    int webMatches = 0;
    while (monikers.Next(1, one, IntPtr.Zero) == 0) {
      string name;
      try { one[0].GetDisplayName(ctx, null, out name); } catch { continue; }
      if (string.Equals(name, path, StringComparison.OrdinalIgnoreCase)) return Get(rot, one[0]);
      if (name.StartsWith("http", StringComparison.OrdinalIgnoreCase)
          && Uri.UnescapeDataString(name).EndsWith("/" + fileName, StringComparison.OrdinalIgnoreCase)) {
        web = one[0];
        webMatches++;
      }
    }
    return webMatches == 1 ? Get(rot, web) : null;
  }

  static object Get(IRunningObjectTable rot, IMoniker moniker) {
    object found;
    return rot.GetObject(moniker, out found) == 0 ? found : null;
  }
}
'@

$serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$serializer.MaxJsonLength = [int]::MaxValue

# RPC_E_CALL_REJECTED, RPC_E_SERVERCALL_RETRYLATER: Excel is in cell edit mode or showing a dialog
$BUSY = @(-2147418111, -2147417846)
# SpecialCells finds nothing
$NO_CELLS = -2146827284
$XL_ALL_FORMAT_CONDITIONS = -4172
$XL_NONE = -4142
# Past this many cells the used range is probably stretched by formatting, so look for the last filled cell instead
$MAX_USED_CELLS = 1000000
$MAX_CELLS = 250000
$CF_BUDGET_MS = 3000
# Conditional-formatting colours of the last read of each sheet, reused while its export and rules are unchanged
$cfCache = @{}
$sha1 = [Security.Cryptography.SHA1]::Create()

function Get-Hash([string]$text) {
  return [BitConverter]::ToString($sha1.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))).Replace('-', '')
}

function Send($reply) {
  $text = $serializer.Serialize($reply)
  $text = [regex]::Replace($text, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  [Console]::Out.WriteLine($text)
  [Console]::Out.Flush()
}

function Test-HResult($err, $codes) {
  for ($e = $err.Exception; $e; $e = $e.InnerException) {
    if ($codes -contains $e.HResult) { return $true }
  }
  return $false
}

function ColumnName([int]$n) {
  $name = ''
  while ($n -gt 0) {
    $m = ($n - 1) % 26
    $name = [string][char](65 + $m) + $name
    $n = ($n - $m - 1) / 26
  }
  return $name
}

function ColumnNumber([string]$name) {
  $n = 0
  foreach ($ch in $name.ToUpperInvariant().ToCharArray()) { $n = $n * 26 + ([int]$ch - 64) }
  return $n
}

function Address([int]$r0, [int]$c0, [int]$r1, [int]$c1) {
  return (ColumnName $c0) + $r0 + ':' + (ColumnName $c1) + $r1
}

function Find-Workbook([string]$path) {
  return [RunningObjects]::Find($path, [IO.Path]::GetFileName($path))
}

function Get-Sheets([string]$path) {
  $wb = Find-Workbook $path
  if ($null -eq $wb) { return @{ open = $false } }
  $sheets = @(foreach ($ws in $wb.Worksheets) { @{ name = $ws.Name; hidden = ($ws.Visible -ne -1) } })
  return @{ open = $true; name = $wb.Name; sheets = $sheets }
}

# The colour the cells of the block show, splitting it (rows first) where they differ: for cells that differ,
# Interior.Color is 0 (black) and ColorIndex is null.
function Add-Fills($ws, $state, [int]$r0, [int]$c0, [int]$r1, [int]$c1) {
  if ($state.clock.ElapsedMilliseconds -gt $CF_BUDGET_MS) { $state.partial = $true; return }
  $interior = $ws.Range((Address $r0 $c0 $r1 $c1)).DisplayFormat.Interior
  $index = $interior.ColorIndex
  if ($index -is [double] -or $index -is [int]) {
    $hex = $null
    if ($index -ne $XL_NONE) {
      $bgr = [int]$interior.Color
      $hex = '{0:X2}{1:X2}{2:X2}' -f ($bgr -band 0xFF), (($bgr -shr 8) -band 0xFF), (($bgr -shr 16) -band 0xFF)
    }
    [void]$state.blocks.Add(@($r0, $c0, $r1, $c1, $hex))
  } elseif ($r1 -gt $r0) {
    $mid = [math]::Floor(($r0 + $r1) / 2)
    Add-Fills $ws $state $r0 $c0 $mid $c1
    Add-Fills $ws $state ($mid + 1) $c0 $r1 $c1
  } elseif ($c1 -gt $c0) {
    $mid = [math]::Floor(($c0 + $c1) / 2)
    Add-Fills $ws $state $r0 $c0 $r1 $mid
    Add-Fills $ws $state $r0 ($mid + 1) $r1 $c1
  }
}

function Read-Sheet([string]$path, [string]$sheetName, [string]$since) {
  $wb = Find-Workbook $path
  if ($null -eq $wb) { return @{ open = $false } }
  $ws = $null
  foreach ($candidate in $wb.Worksheets) {
    if ($candidate.Name -eq $sheetName) { $ws = $candidate; break }
  }
  if ($null -eq $ws) { return @{ open = $true; found = $false } }

  $used = $ws.UsedRange
  $top = [int]$used.Row
  $left = [int]$used.Column
  $bottom = $top + [int]$used.Rows.Count - 1
  $right = $left + [int]$used.Columns.Count - 1
  if (($bottom - $top + 1) * ($right - $left + 1) -gt $MAX_USED_CELLS) {
    # xlFormulas, xlPart, xlByRows / xlByColumns, xlPrevious: the last row and column with anything in them
    $missing = [Type]::Missing
    $last = $ws.Cells.Find('*', $missing, -4123, 2, 1, 2)
    if ($null -ne $last) {
      $bottom = [int]$last.Row
      $right = [int]$ws.Cells.Find('*', $missing, -4123, 2, 2, 2).Column
    }
  }
  if (($bottom - $top + 1) * ($right - $left + 1) -gt $MAX_CELLS) {
    throw "The sheet has more than $MAX_CELLS cells in use, too many to read from Excel."
  }
  $range = $ws.Range((Address $top $left $bottom $right))
  $xml = [string]$range.Value(11)

  # Cells with conditional formatting, as "I4:I43,A10:K12"
  $cfAddress = ''
  try {
    $cfAddress = [string]$range.SpecialCells($XL_ALL_FORMAT_CONDITIONS).Address($false, $false)
  } catch {
    if (-not (Test-HResult $_ @($NO_CELLS))) { throw }
  }

  $hash = Get-Hash "$xml`n$cfAddress"
  $reply = @{ open = $true; found = $true; name = $wb.Name; sheet = $ws.Name; hash = $hash }
  $key = "$path|$($ws.Name)"
  $cached = $cfCache[$key]
  if ($cached -and $cached.hash -ceq $hash) {
    if ($since -ceq $hash) {
      $reply.unchanged = $true
      return $reply
    }
    $blocks = $cached.blocks
    $partial = $false
  } else {
    $state = @{ blocks = (New-Object System.Collections.ArrayList); partial = $false
                clock = [Diagnostics.Stopwatch]::StartNew() }
    foreach ($area in ($cfAddress -split ',' | Where-Object { $_ })) {
      $m = [regex]::Match($area, '^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$')
      if (-not $m.Success) { continue }
      $r0 = [int]$m.Groups[2].Value
      $c0 = ColumnNumber $m.Groups[1].Value
      $r1 = if ($m.Groups[3].Success) { [int]$m.Groups[4].Value } else { $r0 }
      $c1 = if ($m.Groups[3].Success) { ColumnNumber $m.Groups[3].Value } else { $c0 }
      # Only the part inside the range read
      $r0 = [math]::Max($r0, $top); $c0 = [math]::Max($c0, $left)
      $r1 = [math]::Min($r1, $bottom); $c1 = [math]::Min($c1, $right)
      if ($r0 -le $r1 -and $c0 -le $c1) { Add-Fills $ws $state $r0 $c0 $r1 $c1 }
    }
    $blocks = $state.blocks.ToArray()
    $partial = $state.partial
    if ($partial) { $cfCache.Remove($key) }
    else { $cfCache[$key] = @{ hash = $hash; blocks = $blocks } }
  }

  $reply.top = $top
  $reply.left = $left
  $reply.xml = $xml
  $reply.cf = $blocks
  $reply.cfPartial = $partial
  return $reply
}

function Invoke-Request($request) {
  # Excel refuses calls for a moment while it is busy; a cell being edited keeps it busy until Enter or Esc
  for ($attempt = 1; ; $attempt++) {
    try {
      switch ($request['op']) {
        'sheets' { return Get-Sheets $request['path'] }
        'read' { return Read-Sheet $request['path'] $request['sheet'] $request['since'] }
        default { return @{ error = "Unknown op: $($request['op'])" } }
      }
    } catch {
      if (-not (Test-HResult $_ $BUSY)) { return @{ error = $_.Exception.Message } }
      if ($attempt -ge 3) { return @{ busy = $true } }
      Start-Sleep -Milliseconds 250
    }
  }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  try {
    $request = $serializer.DeserializeObject($line)
    $reply = Invoke-Request $request
    $reply.id = $request['id']
  } catch {
    $reply = @{ error = $_.Exception.Message }
  }
  Send $reply
  # Let go of Excel's objects now, or Excel stays running in the background after its window is closed
  $request = $null
  $reply = $null
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
  [GC]::Collect()
}
