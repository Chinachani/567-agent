$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ScreenElementUser32 {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

function ProtectedField($current) {
    if ($current.IsPassword) { return $true }
    $label = "$($current.Name) $($current.AutomationId)"
    return $label -match 'password|passcode|passphrase|secret|token|api[ _-]?key|one[ _-]?time|\b(otp|pin|cvv|cvc)\b|card[ _-]?number|密码|口令|验证码|密钥|银行卡|安全码'
}

# Compare offsets without retrieving the field value. Require a single, collapsed selection.
function FieldMarker($root, $inserted) {
    $field = [System.Windows.Automation.AutomationElement]::FocusedElement
    $info = $field.Current
    if (!$info.HasKeyboardFocus -or !$info.IsEnabled -or $info.IsOffscreen -or
        $info.ControlType -ne [System.Windows.Automation.ControlType]::Edit) { return }
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $ancestor = $field
    for ($i = 0; $i -lt 32; $i++) {
        if ($null -eq $ancestor -or (ProtectedField $ancestor.Current)) { return }
        if ([System.Windows.Automation.Automation]::Compare($ancestor, $root)) { break }
        $ancestor = $walker.GetParent($ancestor)
    }
    if ($i -eq 32) { return }
    $value = $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if ($value.Current.IsReadOnly) { return }
    $pattern = $field.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
    $ranges = $pattern.GetSelection()
    if ($ranges.Length -ne 1) { return }
    $range = $ranges[0]
    $start = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start
    $end = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End
    $unit = [System.Windows.Automation.Text.TextUnit]::Character
    if ($range.CompareEndpoints($start, $range, $end) -ne 0) { return }
    $left = -$range.MoveEndpointByUnit($start, $unit, -65536)
    $right = $range.MoveEndpointByUnit($end, $unit, 65536)
    if ($left -lt $inserted -or $range.CompareEndpoints($start, $pattern.DocumentRange, $start) -ne 0 -or
        $range.CompareEndpoints($end, $pattern.DocumentRange, $end) -ne 0) { return }
    $id = $field.GetRuntimeId() -join ','
    if (!$id -or !$field.Current.HasKeyboardFocus) { return }
    $marker = "$foreground/$($info.ProcessId)/$id/$($left - $inserted)/$right"
    $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($marker))
    return [BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()
}

$request = [Console]::In.ReadLine() | ConvertFrom-Json
$foreground = [ScreenElementUser32]::GetForegroundWindow()
if ($foreground -eq [IntPtr]::Zero) { exit 1 }
if ($request.operation -eq 'focus') {
    ConvertTo-Json -InputObject ([string]$foreground) -Compress
    exit 0
}
if ([string]$foreground -ne [string]$request.focus) { exit 1 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($foreground)
if ($request.operation -eq 'field') {
    $marker = FieldMarker $root ([int]$request.inserted)
    if (!$marker -or $foreground -ne [ScreenElementUser32]::GetForegroundWindow()) { exit 1 }
    ConvertTo-Json -InputObject $marker -Compress
    exit 0
}

$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$pending = New-Object System.Collections.Generic.Stack[System.Windows.Automation.AutomationElement]
$pending.Push($root)
$result = New-Object System.Collections.Generic.List[object]
$timer = [Diagnostics.Stopwatch]::StartNew()
$complete = $true
$remaining = 256
while ($pending.Count -gt 0 -and $remaining -gt 0 -and $result.Count -lt 160 -and $timer.ElapsedMilliseconds -lt 600) {
    $node = $pending.Pop()
    $remaining--
    try {
        $current = $node.Current
        if (ProtectedField $current) { continue }
        $name = [string]$current.Name
        $type = [string]$current.ControlType.ProgrammaticName
        $rect = $current.BoundingRectangle
        if (-not $current.IsOffscreen -and $rect.Width -gt 0 -and $rect.Height -gt 0 -and $name.Length -gt 0) {
            $result.Add([ordered]@{
                role = $type
                name = $name
                automationId = [string]$current.AutomationId
                x = [double]$rect.X
                y = [double]$rect.Y
                width = [double]$rect.Width
                height = [double]$rect.Height
            })
        }
        $child = $walker.GetFirstChild($node)
        while ($null -ne $child) {
            if ($pending.Count -ge $remaining -or $timer.ElapsedMilliseconds -ge 600) { $complete = $false; break }
            $pending.Push($child)
            $child = $walker.GetNextSibling($child)
        }
    } catch {
        $complete = $false
    }
}
if ($foreground -ne [ScreenElementUser32]::GetForegroundWindow()) { exit 1 }
@{ elements = $result.ToArray(); complete = ($complete -and $pending.Count -eq 0) } | ConvertTo-Json -Compress -Depth 4
