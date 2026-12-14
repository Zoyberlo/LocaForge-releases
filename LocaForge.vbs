' Double-click to start LocaForge with NO console window: the same launcher as LocaForge.bat
' (scripts\launcher.ps1), started hidden with -Quiet. The native window opens as usual. A step you
' have to see - a first-run install, a rebuild of the native window, an error - reopens the launcher
' in a normal window. What each launch did goes to logs\launcher.log.
Option Explicit
Dim fso, sh, dir, launcher
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
launcher = dir & "\scripts\launcher.ps1"
If Not fso.FileExists(launcher) Then
  MsgBox "scripts\launcher.ps1 was not found next to LocaForge.vbs.", vbCritical, "LocaForge"
  WScript.Quit 1
End If
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = dir
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & launcher & """ -Quiet", 0, False
