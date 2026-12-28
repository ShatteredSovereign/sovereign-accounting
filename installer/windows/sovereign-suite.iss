; Sovereign Suite Clean Alpha Windows installer.
; Per-user install, no admin prompt. Compile from the repo root with:
;   ISCC.exe installer\windows\sovereign-suite.iss

#ifndef StageDir
  #define StageDir "..\..\stage"
#endif
#ifndef OutputDirPath
  #define OutputDirPath "..\..\dist-installer"
#endif

[Setup]
AppId={{8F3C2A91-6B47-4E1D-9C55-A1B2C3D4E5F6}
AppName=Sovereign Suite
AppVersion=0.2.0
AppPublisher=Infinite Systems LLC
DefaultDirName={localappdata}\SovereignSuite
DefaultGroupName=Sovereign Suite
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
DisableStartupPrompt=yes
OutputDir={#OutputDirPath}
OutputBaseFilename=Sovereign-Suite-Setup-0.2.0
Compression=lzma
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\runtime\node.exe
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartIfNeededByRun=no
InfoAfterFile={#StageDir}\START-HERE.txt

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Sovereign Suite"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\SovereignSuite.vbs"""; WorkingDir: "{app}"; Comment: "Open Sovereign Suite"; IconFilename: "{app}\runtime\node.exe"
Name: "{autodesktop}\Sovereign Suite"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\SovereignSuite.vbs"""; WorkingDir: "{app}"; Comment: "Open Sovereign Suite"; IconFilename: "{app}\runtime\node.exe"

[Run]
Filename: "{app}\START-HERE.txt"; Description: "Show START-HERE.txt"; Flags: postinstall shellexec nowait skipifsilent
Filename: "{sys}\wscript.exe"; Parameters: """{app}\SovereignSuite.vbs"""; Description: "Open Sovereign Suite"; Flags: postinstall nowait skipifsilent unchecked

[Code]
var
  SetupPage: TInputOptionWizardPage;
  FolderPage: TInputDirWizardPage;

function LocalAppSetupPath: String;
begin
  Result := ExpandConstant('{localappdata}\SovereignSuite\setup.json');
end;

function JsonEscape(const Value: String): String;
begin
  Result := Value;
  StringChangeEx(Result, '\', '\\', True);
  StringChangeEx(Result, '"', '\"', True);
end;

procedure WriteSetupJson;
var
  Mode: String;
  Folder: String;
  Payload: String;
  DirPath: String;
begin
  if WizardSilent or (SetupPage = nil) then
    Mode := 'main-firm'
  else if SetupPage.SelectedValueIndex = 1 then
    Mode := 'join-firm'
  else
    Mode := 'main-firm';
  if WizardSilent or (FolderPage = nil) then
    Folder := ''
  else
    Folder := Trim(FolderPage.Values[0]);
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

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    WriteSetupJson;
end;
