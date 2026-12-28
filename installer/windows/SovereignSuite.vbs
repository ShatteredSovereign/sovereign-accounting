' Hidden launcher: starts the bundled Node runtime with no console window.
Option Explicit
Dim shell, fso, root, nodeExe, launcher
Set shell = CreateObject("Wscript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
nodeExe = root & "\runtime\node.exe"
launcher = root & "\suite-launcher.mjs"
shell.CurrentDirectory = root
shell.Run """" & nodeExe & """ """ & launcher & """", 0, False
