$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ScreenElementUser32 {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

$request = [Console]::In.ReadLine() | ConvertFrom-Json
$foreground = [ScreenElementUser32]::GetForegroundWindow()
if ($foreground -eq [IntPtr]::Zero -or [string]$foreground -ne [string]$request.focus) {
    '[]'
    exit 0
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($foreground)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$pending = New-Object System.Collections.Generic.Stack[System.Windows.Automation.AutomationElement]
$pending.Push($root)
$result = New-Object System.Collections.Generic.List[object]
$deadline = [DateTime]::UtcNow.AddMilliseconds(600)

while ($pending.Count -gt 0 -and $result.Count -lt 160 -and [DateTime]::UtcNow -lt $deadline) {
    $node = $pending.Pop()
    try {
        $current = $node.Current
        if ($current.IsPassword) { continue }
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
            $pending.Push($child)
            $child = $walker.GetNextSibling($child)
        }
    } catch {
        continue
    }
}

$result | ConvertTo-Json -Compress -Depth 4
