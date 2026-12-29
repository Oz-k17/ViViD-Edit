# 窓の × と同じ合図を送り、出てきた「書き出しの途中です」の、指定したボタンを押す。 使い方: dialog.ps1 -Button 閉じる
param([string]$Button)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Win {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  public static void Click(IntPtr h, int x, int y) { SetForegroundWindow(h); System.Threading.Thread.Sleep(300); SetCursorPos(x, y); System.Threading.Thread.Sleep(150); mouse_event(2, 0, 0, 0, IntPtr.Zero); System.Threading.Thread.Sleep(80); mouse_event(4, 0, 0, 0, IntPtr.Zero); }
  public static List<IntPtr> Of(uint pid) { var r = new List<IntPtr>(); EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) r.Add(h); return true; }, IntPtr.Zero); return r; }
  public static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
}
"@
$p = Get-Process | Where-Object { $_.ProcessName -eq "ViViD Edit" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { "窓がありません"; exit 1 }
$before = [Win]::Of($p.Id)
foreach ($h in $before) { if ([Win]::Class($h) -like "Chrome_WidgetWin*") { [void][Win]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); break } }
$any = [System.Windows.Automation.Condition]::TrueCondition
$seen = @()
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 250
  foreach ($h in [Win]::Of($p.Id)) {
    if ($before.Contains($h)) { continue }
    $w = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $all = @($w.FindAll("Descendants", $any))
    $seen = @("[" + [Win]::Class($h) + "] " + (($all | ForEach-Object { $_.Current.Name }) -join " / "))
    $b = $all | Where-Object { $_.Current.Name -eq $Button -and $_.Current.IsEnabled } | Select-Object -First 1
    if (-not $b) { continue }
    "出た: " + $seen
    # 人と同じように、マウスで押す（自動操作の Invoke は、この知らせには効かない）。閉じたかまで見る。
    $r = $b.Current.BoundingRectangle
    for ($n = 0; $n -lt 3; $n++) {
      [Win]::Click($h, [int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
      Start-Sleep -Milliseconds 1200
      if (-not ([Win]::Of($p.Id)).Contains($h)) { exit 0 }
      if ($p.HasExited) { exit 0 }
    }
    "押しても閉じません"
    exit 1
  }
}
"聞かれませんでした。いまの窓: " + (([Win]::Of($p.Id) | ForEach-Object { [Win]::Class($_) }) -join ", ") + " " + $seen
exit 1
