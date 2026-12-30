# A small app for the screen tests, so they never touch a real one. Prints where its button is and then every event.
param([Parameter(Mandatory)][string] $Title)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Test -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
[StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int size);
'@
[void][Test.Win]::SetProcessDPIAware()
$form = New-Object Windows.Forms.Form -Property @{ Text = $Title; Width = 420; Height = 300; TopMost = $true; StartPosition = 'Manual'; Location = '60,60' }
$box = New-Object Windows.Forms.TextBox -Property @{ AccessibleName = 'Note'; Multiline = $true; Left = 20; Top = 20; Width = 340; Height = 90; AcceptsReturn = $true }
$button = New-Object Windows.Forms.Button -Property @{ Text = 'Press me'; Left = 20; Top = 140; Width = 140; Height = 40 }
$label = New-Object Windows.Forms.Label -Property @{ Text = 'Pressed 0'; Left = 180; Top = 150; Width = 160 }
$script:count = 0
$button.Add_Click({ $script:count++; $label.Text = "Pressed $script:count" })
$form.Controls.AddRange(@($box, $button, $label))
$form.Add_Shown({
        # The test starts this script without a console window, and Windows hides its first window too.
        [void][Test.Win]::ShowWindow($form.Handle, 5)
        $window = New-Object Test.Win+Rect
        [void][Test.Win]::DwmGetWindowAttribute($form.Handle, 9, [ref]$window, 16)
        $middle = $button.PointToScreen((New-Object Drawing.Point 70, 20))
        [Console]::WriteLine("button $($middle.X - $window.Left) $($middle.Y - $window.Top)")
    })
[void]$form.ShowDialog()
