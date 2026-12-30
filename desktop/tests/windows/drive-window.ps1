# Presses the buttons of the BotSailer window the way a screen reader does, without the mouse.
# Reads "action|name" lines and answers each with one line.
param([Parameter(Mandatory)][int] $LauncherId)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type -Namespace Test -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
'@
[void][Test.Win]::SetProcessDPIAware()
$automation = [Windows.Automation.AutomationElement]
$window = $null
for ($i = 0; $i -lt 100 -and -not $window; $i++) {
    $child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$LauncherId" | Where-Object Name -NE 'conhost.exe' | Select-Object -First 1
    if ($child) {
        $process = Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue
        if ($process -and $process.MainWindowHandle -ne 0) { $window = $automation::FromHandle($process.MainWindowHandle) }
    }
    if (-not $window) { Start-Sleep -Milliseconds 100 }
}
if (-not $window) { throw 'The BotSailer window did not open.' }
'ready'
while ($null -ne ($line = [Console]::In.ReadLine())) {
    $action, $name = $line -split '\|', 2
    try {
        if ($action -eq 'picture') {
            $size = $window.Current.BoundingRectangle
            $bitmap = New-Object Drawing.Bitmap ([int]$size.Width), ([int]$size.Height)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $dc = $graphics.GetHdc()
            [void][Test.Win]::PrintWindow($process.MainWindowHandle, $dc, 2)
            $graphics.ReleaseHdc($dc)
            $bitmap.Save($name)
            'ok'
            continue
        }
        if ($action -eq 'height') {
            # As when someone drags the edge. The resize of UI Automation hides WPF windows.
            [void][Test.Win]::SetWindowPos($process.MainWindowHandle, 0, 0, 0, [int]$window.Current.BoundingRectangle.Width, [int]$name, 0x16)
            'ok'
            continue
        }
        if ($action -eq 'texts') {
            $all = $window.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)
            (($all | Where-Object { -not $_.Current.IsOffscreen } | ForEach-Object { $_.Current.Name }) -join ' | ') -replace '\s+', ' '
            continue
        }
        $condition = New-Object Windows.Automation.PropertyCondition $automation::NameProperty, $name
        $element = $null
        for ($i = 0; $i -lt 30 -and -not $element; $i++) {
            $element = $window.FindFirst('Descendants', $condition)
            if (-not $element) { Start-Sleep -Milliseconds 100 }
        }
        if (-not $element) { "missing $name"; continue }
        switch ($action) {
            'state' { [string]$element.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Current.ToggleState }
            'toggle' { $element.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Toggle(); 'ok' }
            'press' { $element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); 'ok' }
        }
    } catch { "failed $($_.Exception.Message)" }
}
