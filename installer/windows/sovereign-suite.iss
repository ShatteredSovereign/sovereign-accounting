; Sovereign Suite Clean Alpha Windows installer.
; Per-user install, no admin prompt. Compile from the repo root with:
;   ISCC.exe installer\windows\sovereign-suite.iss

#ifndef StageDir
  #define StageDir "..\..\stage"
#endif
#ifndef OutputDirPath
  #define OutputDirPath "..\..\dist-installer"
#endif
#ifndef InstallerTag
  #define InstallerTag "installer-v0.2.0"
#endif
#ifndef InstallerVersion
  #define InstallerVersion "0.2.0"
#endif

[Setup]
AppId={{8F3C2A91-6B47-4E1D-9C55-A1B2C3D4E5F6}
AppName=Sovereign Suite
AppVersion={#InstallerVersion}
AppPublisher=Infinite Systems LLC
DefaultDirName={localappdata}\SovereignSuite
DefaultGroupName=Sovereign Suite
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
DisableStartupPrompt=yes
OutputDir={#OutputDirPath}
OutputBaseFilename=Sovereign-Suite-Setup-{#InstallerVersion}
Compression=lzma
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\runtime\node.exe
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartIfNeededByRun=no
UsePreviousAppDir=yes
InfoAfterFile={#StageDir}\START-HERE.txt

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Dirs]
Name: "{app}\data"; Flags: uninsneveruninstall

[Files]
; Never copy over user books, license activation, or setup.json on upgrade/reinstall.
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "data\*,data,setup.json,license-activation.json,installer-version.json"

[Icons]
Name: "{autoprograms}\Sovereign Suite"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\SovereignSuite.vbs"""; WorkingDir: "{app}"; Comment: "Open Sovereign Suite"; IconFilename: "{app}\runtime\node.exe"
Name: "{autodesktop}\Sovereign Suite"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\SovereignSuite.vbs"""; WorkingDir: "{app}"; Comment: "Open Sovereign Suite"; IconFilename: "{app}\runtime\node.exe"

[Run]
Filename: "{app}\runtime\node.exe"; Parameters: """{app}\post-install.mjs"" --install-root ""{app}"" --local-app ""{localappdata}\SovereignSuite"" --tag ""{#InstallerTag}"" --version ""{#InstallerVersion}"" --mode ""{code:SetupMode}"" --shared-folder ""{code:SharedFolder}"""; Flags: runhidden waituntilterminated
Filename: "{app}\START-HERE.txt"; Description: "Show START-HERE.txt"; Flags: postinstall shellexec nowait skipifsilent
Filename: "{sys}\wscript.exe"; Parameters: """{app}\SovereignSuite.vbs"""; Description: "Open Sovereign Suite"; Flags: postinstall nowait skipifsilent unchecked

[UninstallDelete]
; User data stays on disk after uninstall.

[Code]
var
  SetupPage: TInputOptionWizardPage;
  FolderPage: TInputDirWizardPage;

function LocalAppSetupPath: String;
begin
  Result := ExpandConstant('{localappdata}\SovereignSuite\setup.json');
end;

function AppSetupPath: String;
begin
  Result := ExpandConstant('{app}\setup.json');
end;

function JsonEscape(const Value: String): String;
begin
  Result := Value;
  StringChangeEx(Result, '\', '\\', True);
  StringChangeEx(Result, '"', '\"', True);
end;

function SetupMode(Param: String): String;
begin
  if WizardSilent or (SetupPage = nil) then
    Result := 'main-firm'
  else if SetupPage.SelectedValueIndex = 1 then
    Result := 'join-firm'
  else
    Result := 'main-firm';
end;

function SharedFolder(Param: String): String;
begin
  if WizardSilent or (FolderPage = nil) then
    Result := ''
  else
    Result := Trim(FolderPage.Values[0]);
end;

function ExistingSetupPresent: Boolean;
begin
  Result := FileExists(AppSetupPath) or FileExists(LocalAppSetupPath);
end;

procedure WriteSetupJson;
var
  Mode: String;
  Folder: String;
  Payload: String;
  DirPath: String;
begin
  { Upgrade/reinstall: keep the existing setup.json verbatim. }
  if ExistingSetupPresent then
    Exit;
  Mode := SetupMode('');
  Folder := SharedFolder('');
  DirPath := ExpandConstant('{localappdata}\SovereignSuite');
  ForceDirectories(DirPath);
  Payload :=
    '{' + #13#10 +
    '  "schemaVersion": "sovereign.suite-setup.v1",' + #13#10 +
    '  "mode": "' + Mode + '",' + #13#10;
  if Folder = '' then
    Payload := Payload + '  "sharedFolder": null,' + #13#10
  else
    Payload := Payload + '  "sharedFolder": "' + JsonEscape(Folder) + '",' + #13#10;
  Payload := Payload +
    '  "installedAt": "' + GetDateTimeString('yyyy-mm-dd hh:nn:ss', '-', ':') + '"' + #13#10 +
    '}' + #13#10;
  SaveStringToFile(LocalAppSetupPath, Payload, False);
  if CompareText(AppSetupPath, LocalAppSetupPath) <> 0 then
    SaveStringToFile(AppSetupPath, Payload, False);
end;

procedure WriteInstallerVersionJson;
var
  Payload: String;
begin
  ForceDirectories(ExpandConstant('{app}'));
  Payload :=
    '{' + #13#10 +
    '  "tag": "{#InstallerTag}",' + #13#10 +
    '  "version": "{#InstallerVersion}",' + #13#10 +
    '  "installedAt": "' + GetDateTimeString('yyyy-mm-dd hh:nn:ss', '-', ':') + '"' + #13#10 +
    '}' + #13#10;
  SaveStringToFile(ExpandConstant('{app}\installer-version.json'), Payload, False);
end;

procedure InitializeWizard;
begin
  if WizardSilent then
    Exit;
  SetupPage := CreateInputOptionPage(wpSelectDir,
    'How will this computer be used?',
    'Choose one setup option.',
    'Pick the choice that matches this computer.',
    True, False);
  SetupPage.Add('Set up main firm computer');
  SetupPage.Add('Join existing firm');
  SetupPage.SelectedValueIndex := 0;

  FolderPage := CreateInputDirPage(SetupPage.ID,
    'Shared folder (optional)',
    'You can name a shared folder now or skip this.',
    'If your firm already has a shared folder, pick it here. You can leave this blank.',
    False, '');
  FolderPage.Add('Shared folder');
end;

procedure StopBundledNodeProcesses;
var
  ResultCode: Integer;
  AppDir: String;
  PsCmd: String;
begin
  AppDir := ExpandConstant('{app}');
  StringChangeEx(AppDir, '''', '''''', True);
  PsCmd := '-NoProfile -NonInteractive -WindowStyle Hidden -Command "Get-CimInstance Win32_Process -Filter ''Name = "node.exe"'' | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(''' + AppDir + '\runtime\'', [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"';
  Exec('powershell.exe', PsCmd, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(400);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
  begin
    StopBundledNodeProcesses;
  end;
  if CurStep = ssPostInstall then
  begin
    WriteSetupJson;
    WriteInstallerVersionJson;
  end;
end;
