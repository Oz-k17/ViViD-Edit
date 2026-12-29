# 窓の × と同じ合図を送り、出てきた「書き出しの途中です」の、指定したボタンを押す。 使い方: dialog.ps1 -Button 閉じる
param([string]$Button)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$p = Get-Process | Where-Object { $_.ProcessName -eq "ViViD Edit" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { "窓がありません"; exit 1 }
[void]$p.CloseMainWindow()
$A = [System.Windows.Automation.AutomationElement]
$name = New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, $Button)
$kind = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$both = New-Object System.Windows.Automation.AndCondition($name, $kind)
$mine = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, $p.Id)
$dialog = New-Object System.Windows.Automation.AndCondition($mine, (New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, "#32770")))
for ($i = 0; $i -lt 40; $i++) {
  $d = $A::RootElement.FindFirst("Descendants", $dialog)
  if ($d) {
    $b = $d.FindFirst("Descendants", $both)
    if ($b) {
      $all = $d.FindAll("Descendants", [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }
      "出た: " + ($all -join " / ")
      $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
      exit 0
    }
  }
  Start-Sleep -Milliseconds 250
}
"聞かれませんでした"
exit 1
