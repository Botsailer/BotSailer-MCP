# Gives the finished EXE the BotSailer icon in place of the Node one.
param([Parameter(Mandatory)][string] $Exe, [Parameter(Mandatory)][string] $Icon)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace BotSailer -Name Resources -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
[DllImport("kernel32.dll", SetLastError = true)]
public static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
[DllImport("kernel32.dll", SetLastError = true)]
public static extern bool EndUpdateResource(IntPtr update, bool discard);
'@
function Assert-Win32([bool] $ok, [string] $step) {
    if (-not $ok) { throw "$step failed with Windows error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
}
$bytes = [IO.File]::ReadAllBytes($Icon)
$count = [BitConverter]::ToUInt16($bytes, 4)
$update = [BotSailer.Resources]::BeginUpdateResource($Exe, $false)
Assert-Win32 ($update -ne [IntPtr]::Zero) 'Opening the EXE'
# In a program the list of sizes names each image by number instead of by its position in the file.
$group = New-Object IO.MemoryStream
$group.Write($bytes, 0, 6)
for ($i = 0; $i -lt $count; $i++) {
    $entry = 6 + 16 * $i
    $size = [BitConverter]::ToUInt32($bytes, $entry + 8)
    $image = New-Object byte[] $size
    [Array]::Copy($bytes, [BitConverter]::ToUInt32($bytes, $entry + 12), $image, 0, $size)
    Assert-Win32 ([BotSailer.Resources]::UpdateResource($update, [IntPtr]3, [IntPtr]($i + 1), 1033, $image, $size)) 'Adding an image'
    $group.Write($bytes, $entry, 12)
    $group.Write([BitConverter]::GetBytes([uint16]($i + 1)), 0, 2)
}
$list = $group.ToArray()
Assert-Win32 ([BotSailer.Resources]::UpdateResource($update, [IntPtr]14, [IntPtr]1, 1033, $list, $list.Length)) 'Adding the icon'
Assert-Win32 ([BotSailer.Resources]::EndUpdateResource($update, $false)) 'Saving the EXE'
