export type Env = Record<string, string | undefined>;
export interface Installer {
  tag: string;
  version: string;
  exe: string;
}
export interface FileInfo {
  size: number;
  sha256: string;
}
export type Gh = (args: string[], outputFile?: string) => { status: number; stdout: Buffer; stderr: string };

export function resolveInstaller(env: Env): Installer;
export function writeChecksum(dir: string, info: Installer): string;
export function verifyBundle(dir: string, info: Installer): FileInfo;
export function publishInstaller(env: Env, dir?: string, gh?: Gh): void;
