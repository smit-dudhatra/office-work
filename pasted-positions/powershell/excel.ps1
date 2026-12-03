# Reads a sheet of a workbook that is open in Excel, for server/excel.js. Runs in Windows PowerShell 5.1.
#
# One JSON request per line on stdin, one JSON reply per line on stdout (ASCII only, so the console code page
# doesn't matter):
#   { id, op: 'sheets', path }       -> { id, open: false } | { id, open: true, name, sheets: [{ name, hidden }] }
#   { id, op: 'read', path, sheet, since?, colors? }
#                                    -> { id, open: false } | { id, open: true, found: false }
#                                     | { id, open: true, found: true, name, sheet, hash, unchanged: true }
#                                     | { id, open: true, found: true, name, sheet, hash, top, left, xml, cf, cfPartial }
#   any request                      -> { id, busy: true } while Excel refuses calls (a cell is being edited, a dialog
#                                       is open), or { id, error } (prefixed with the step that failed)
#
# `xml` is the sheet's used range as Excel's XML Spreadsheet 2003 (Range.Value(11)): the values as they are now,
# unsaved edits included, with their number formats and fills, in one call. `top` / `left` are the sheet row and
# column (from 1) of its first cell. That export leaves out conditional formatting, so `cf` gives the colour shown by
# every cell that has some, as blocks [row0, col0, row1, col1, 'RRGGBB' or null for none] in sheet rows and columns.
# Excel takes ~20 ms per DisplayFormat call however many cells it covers, so blocks are split only where colours
# differ, the result is reused while the sheet is unchanged, and probing stops after $CF_BUDGET_MS (`cfPartial`).
# `hash` identifies what was read; when it equals `since` (the hash of the caller's last read) and the colours are
# known, the reply is just `unchanged`, so an unchanged sheet isn't sent again.
# With `colors: false` the conditional-formatting colours aren't looked at (`cf` is empty), for a sheet read only
# for its values: Excel then only exports the cells.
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

# RPC_E_CALL_REJECTED, RPC_E_SERVERCALL_RETRYLATER: Excel is in cell edit mode or showing a dialog;
# VBA_E_IGNORE (0x800AC472): it is ignoring calls for a moment
$RPC_E_CALL_REJECTED = -2147418111
$BUSY = @($RPC_E_CALL_REJECTED, -2147417846, -2146777998)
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
# What the request is doing, for its error message
$step = ''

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

function New-Refused {
  return New-Object Runtime.InteropServices.COMException -ArgumentList 'Excel did not answer.', $RPC_E_CALL_REJECTED
}

# While Excel refuses calls, PowerShell gives $null for a property read instead of an error (only method calls
# throw), which would read as no sheets, or an empty used range that Range() then rejects with 0x800A03EC. So what
# can't be empty is checked, and $null counts as Excel refusing, the same as the busy errors.
function Assert-Answered {
  foreach ($value in $args) {
    if ($null -eq $value) { throw (New-Refused) }
  }
}

# Asks Excel something harmless through IDispatch directly, so a refusal comes back as Excel's own error
function Assert-Answering($wb) {
  [void][System.__ComObject].InvokeMember('Name', [Reflection.BindingFlags]::GetProperty, $null, $wb, $null)
}

# Every worksheet of the workbook. A refused enumeration would just end the list early, so it is checked against Count.
function Get-Worksheets($wb) {
  $worksheets = $wb.Worksheets
  Assert-Answered $worksheets
  $list = @(foreach ($ws in $worksheets) { $ws })
  $count = $worksheets.Count
  Assert-Answered $count
  if ($list.Count -ne $count) { throw (New-Refused) }
  return ,$list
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
  $script:step = 'listing the sheets'
  $wb = Find-Workbook $path
  if ($null -eq $wb) { return @{ open = $false } }
  Assert-Answering $wb
  $sheets = @(foreach ($ws in (Get-Worksheets $wb)) {
    $name = $ws.Name
    $visible = $ws.Visible
    Assert-Answered $name $visible
    @{ name = $name; hidden = ($visible -ne -1) }
  })
  $bookName = $wb.Name
  Assert-Answered $bookName
  return @{ open = $true; name = $bookName; sheets = $sheets }
}

# The colour the cells of the block show, splitting it (rows first) where they differ: for cells that differ,
# Interior.Color is 0 (black) and ColorIndex is null.
function Add-Fills($ws, $state, [int]$r0, [int]$c0, [int]$r1, [int]$c1) {
  if ($state.clock.ElapsedMilliseconds -gt $CF_BUDGET_MS) { $state.partial = $true; return }
  $interior = $ws.Range((Address $r0 $c0 $r1 $c1)).DisplayFormat.Interior
  Assert-Answered $interior
  $index = $interior.ColorIndex
  if ($index -is [double] -or $index -is [int]) {
    $hex = $null
    if ($index -ne $XL_NONE) {
      $color = $interior.Color
      Assert-Answered $color
      $bgr = [int]$color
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

function Read-Sheet([string]$path, [string]$sheetName, [string]$since, [bool]$colors) {
  $script:step = 'finding the sheet'
  $wb = Find-Workbook $path
  if ($null -eq $wb) { return @{ open = $false } }
  Assert-Answering $wb
  $ws = $null
  foreach ($candidate in (Get-Worksheets $wb)) {
    $name = $candidate.Name
    Assert-Answered $name
    if ($name -eq $sheetName) { $ws = $candidate; $wsName = $name; break }
  }
  if ($null -eq $ws) { return @{ open = $true; found = $false } }
  $bookName = $wb.Name
  Assert-Answered $bookName

  $script:step = 'reading the used range'
  $used = $ws.UsedRange
  Assert-Answered $used
  $top = [int]$used.Row
  $left = [int]$used.Column
  $bottom = $top + [int]$used.Rows.Count - 1
  $right = $left + [int]$used.Columns.Count - 1
  # Every sheet has at least A1, so less is a refused read
  if ($top -lt 1 -or $left -lt 1 -or $bottom -lt $top -or $right -lt $left) { throw (New-Refused) }
  if (($bottom - $top + 1) * ($right - $left + 1) -gt $MAX_USED_CELLS) {
    # xlFormulas, xlPart, xlByRows / xlByColumns, xlPrevious: the last row and column with anything in them
    $missing = [Type]::Missing
    $cells = $ws.Cells
    Assert-Answered $cells
    $last = $cells.Find('*', $missing, -4123, 2, 1, 2)
    if ($null -ne $last) {
      $bottom = [int]$last.Row
      $right = [int]$cells.Find('*', $missing, -4123, 2, 2, 2).Column
      if ($bottom -lt 1 -or $right -lt 1) { throw (New-Refused) }
    }
  }
  if (($bottom - $top + 1) * ($right - $left + 1) -gt $MAX_CELLS) {
    throw "The sheet has more than $MAX_CELLS cells in use, too many to read from Excel."
  }
  $script:step = 'reading the cells'
  $range = $ws.Range((Address $top $left $bottom $right))
  Assert-Answered $range
  $xml = $range.Value(11)
  Assert-Answered $xml
  $xml = [string]$xml

  # Values only: no conditional-formatting colours to look for, so the cells are the whole read
  if (-not $colors) {
    $hash = Get-Hash $xml
    $reply = @{ open = $true; found = $true; name = $bookName; sheet = $wsName; hash = $hash }
    if ($since -ceq $hash) {
      $reply.unchanged = $true
    } else {
      $reply.top = $top
      $reply.left = $left
      $reply.xml = $xml
      $reply.cf = @()
      $reply.cfPartial = $false
    }
    return $reply
  }

  # Cells with conditional formatting, as "I4:I43,A10:K12"
  $script:step = 'finding conditional formatting'
  $cfAddress = ''
  try {
    $cfAddress = $range.SpecialCells($XL_ALL_FORMAT_CONDITIONS).Address($false, $false)
    Assert-Answered $cfAddress
    $cfAddress = [string]$cfAddress
  } catch {
    if (-not (Test-HResult $_ @($NO_CELLS))) { throw }
  }

  $hash = Get-Hash "$xml`n$cfAddress"
  $reply = @{ open = $true; found = $true; name = $bookName; sheet = $wsName; hash = $hash }
  $key = "$path|$wsName"
  $cached = $cfCache[$key]
  if ($cached -and $cached.hash -ceq $hash) {
    if ($since -ceq $hash) {
      $reply.unchanged = $true
      return $reply
    }
    $blocks = $cached.blocks
    $partial = $false
  } else {
    $script:step = 'reading conditional-formatting colours'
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
    # A colour read refused midway looks like no colour (ColorIndex $null): don't keep what Excel may not have answered
    Assert-Answering $wb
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
        # `colors` left out means true
        'read' { return Read-Sheet $request['path'] $request['sheet'] $request['since'] ($request['colors'] -ne $false) }
        default { return @{ error = "Unknown op: $($request['op'])" } }
      }
    } catch {
      if (-not (Test-HResult $_ $BUSY)) {
        $message = $_.Exception.Message
        return @{ error = $(if ($script:step) { "${script:step}: $message" } else { $message }) }
      }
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
