/**
 * Pure Windows desktop-window launch helper.
 * Prefers a dedicated Edge/Chrome --app window; falls back to the default browser.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const DESKTOP_WINDOW_SIZE = '1360,860';
export const DESKTOP_WINDOW_DIRNAME = 'app-window';

/**
 * Standard Edge then Chrome install locations on Windows 10/11.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function desktopBrowserCandidates(env = process.env) {
  const programFiles = env['ProgramFiles'] || 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = env['LOCALAPPDATA'] || '';
  const roots = [programFiles, programFilesX86, localAppData].filter((root) => root !== '');
  const edge = roots.map((root) => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  const chrome = roots.map((root) => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  return [...edge, ...chrome];
}

/**
 * Dedicated Sovereign Suite profile directory under LocalAppData.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function desktopWindowUserDataDir(env = process.env) {
  const localAppData = env['LOCALAPPDATA'] || '';
  if (localAppData === '') return join('SovereignSuite', DESKTOP_WINDOW_DIRNAME);
  return join(localAppData, 'SovereignSuite', DESKTOP_WINDOW_DIRNAME);
}

/**
 * Build a standalone app-window launch, or the cmd start fallback.
 * @param {string} url
 * @param {{ env?: NodeJS.ProcessEnv, existsSync?: (path: string) => boolean, userDataDir?: string }} [opts]
 */
export function buildDesktopWindowLaunch(url, opts = {}) {
  const env = opts.env ?? process.env;
  const exists = opts.existsSync ?? existsSync;
  const browser = desktopBrowserCandidates(env).find((candidate) => exists(candidate));
  if (browser === undefined) {
    return {
      mode: 'browser-tab',
      command: 'cmd.exe',
      args: ['/c', 'start', '', url],
      userDataDir: null,
    };
  }
  const userDataDir = opts.userDataDir ?? desktopWindowUserDataDir(env);
  return {
    mode: 'app-window',
    command: browser,
    args: [
      `--app=${url}`,
      `--user-data-dir=${userDataDir}`,
      `--window-size=${DESKTOP_WINDOW_SIZE}`,
      '--new-window',
    ],
    userDataDir,
  };
}
