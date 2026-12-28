export const DEFAULT_UI_PORT: 4173;
export const LOOPBACK_HOST: '127.0.0.1';

export interface ModuleLaunchSpec {
  readonly name: string;
  readonly binRel: string;
  readonly defaultPort: number;
  readonly uiArgs: (port: number, dataDir: string) => string[];
}

export const MODULE_LAUNCH_SPECS: readonly ModuleLaunchSpec[];

export function resolveInstallRoot(fromUrl?: string): string;
export function bundledNodePath(installRoot: string): string;
export function moduleRoot(installRoot: string, moduleName: string): string;
export function moduleBinPath(installRoot: string, moduleName: string): string;
export function defaultDataDir(installRoot: string, moduleName: string): string;

export function buildAccountingUiCommand(opts: {
  installRoot: string;
  port?: number;
  dataDir?: string;
}): { command: string; args: string[]; port: number; url: string };

export function buildModuleCommand(opts: {
  installRoot: string;
  moduleName: string;
  extraArgs?: readonly string[];
  port?: number;
}): { command: string; args: string[] };

export function commandContainsHostFlag(args: readonly string[]): boolean;

export function parseLauncherArgs(argv: readonly string[]): {
  headless: boolean;
  printCommand: boolean;
  port: number;
  moduleName: string;
  extraArgs: string[];
  help: boolean;
};

export function readInstalledSetup(installRoot: string): {
  schemaVersion: string;
  mode: string;
  sharedFolder: string | null;
  installedAt: string;
} | null;

export function waitForHttpOk(url: string, timeoutMs?: number): Promise<boolean>;
export function openDefaultBrowser(url: string): void;
export function main(argv?: readonly string[], installRoot?: string): Promise<number>;

export function desktopBrowserCandidates(env?: NodeJS.ProcessEnv): string[];
export function desktopWindowUserDataDir(env?: NodeJS.ProcessEnv): string;
export function buildDesktopWindowLaunch(
  url: string,
  opts?: {
    env?: NodeJS.ProcessEnv;
    existsSync?: (path: string) => boolean;
    userDataDir?: string;
  },
): {
  mode: 'app-window' | 'browser-tab';
  command: string;
  args: string[];
  userDataDir: string | null;
};
