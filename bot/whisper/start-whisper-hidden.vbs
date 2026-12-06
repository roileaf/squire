' Starts start-whisper.ps1 with no visible window (Windows Terminal ignores -WindowStyle Hidden).
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\start-whisper.ps1"""
CreateObject("WScript.Shell").Run cmd, 0, False
