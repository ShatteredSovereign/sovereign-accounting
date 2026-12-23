/**
 * `sa --version` and `sa -v`: print the version from package.json and stop, before any other
 * argument is parsed. The version is read from the package file, so it can never drift from it.
 */
import { readFileSync } from 'node:fs';

/** True when the command line asks only for the version: `--version` or `-v` as the first argument. */
export function isVersionRequest(args: readonly string[]): boolean {
  return args[0] === '--version' || args[0] === '-v';
}

/** The `version` field of this package's package.json (the file sits two folders above dist/cli). */
export function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}
