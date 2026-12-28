/**
 * Zero-dependency browser & server-shared UX helpers: QuickBooks date stepping,
 * keyboard shortcut dispatcher, command palette filter, and theme toggle (FM-026).
 */
import type { ShortcutHint } from './layout.ts';

export { evaluateInlineMath } from './math-parser.ts';

const ISO_DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const LAST_MONTH_INDEX = 11;
const LAST_DAY_OF_YEAR = 31;

/** Standard QuickBooks-familiar keyboard shortcuts supported across Sovereign UI apps. */
export const SOVEREIGN_SHORTCUTS: readonly ShortcutHint[] = [
  { keys: 'Ctrl+K', label: 'Command Palette' },
  { keys: 'Ctrl+A', label: 'Chart of Accounts' },
  { keys: 'Ctrl+R', label: 'Reconcile / Register' },
  { keys: 'Ctrl+I', label: 'New Invoice' },
  { keys: 'Ctrl+W', label: 'New Bill / Check' },
  { keys: 'Ctrl+J', label: 'New Journal Entry' },
  { keys: 'Ctrl+F', label: 'Find / Search' },
  { keys: 'Ctrl+Enter', label: 'Save & Close' },
];

const SHORTCUT_ACTION_MAP: ReadonlyMap<string, string> = new Map([
  ['k', 'command-palette'],
  ['a', 'chart-of-accounts'],
  ['r', 'reconcile'],
  ['i', 'new-invoice'],
  ['w', 'new-bill'],
  ['j', 'new-journal-entry'],
  ['f', 'find'],
  ['enter', 'save-and-close'],
]);

function formatUtcIso(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseStrictIsoDate(iso: string): Date | null {
  const m = ISO_DATE_RE.exec(iso);
  if (m === null) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

type DateStepFn = (dt: Date, today: Date) => Date;

const DATE_STEPPERS: ReadonlyMap<string, DateStepFn> = new Map<string, DateStepFn>([
  ['+', (dt) => new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + 1))],
  ['-', (dt) => new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() - 1))],
  ['t', (_dt, today) => today],
  ['m', (dt) => new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), 1))],
  ['h', (dt) => new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0))],
  ['y', (dt) => new Date(Date.UTC(dt.getUTCFullYear(), 0, 1))],
  ['r', (dt) => new Date(Date.UTC(dt.getUTCFullYear(), LAST_MONTH_INDEX, LAST_DAY_OF_YEAR))],
]);

/**
 * Applies QuickBooks-style single-key date stepping (+, -, T, M, H, Y, R) to an ISO YYYY-MM-DD date.
 * Returns the original string unchanged if the key is unrecognized or the date is invalid.
 */
export function stepQuickBooksDate(isoDate: string, key: string, todayIso?: string): string {
  const dt = parseStrictIsoDate(isoDate);
  if (dt === null) return isoDate;
  const stepper = DATE_STEPPERS.get(key.toLowerCase());
  if (stepper === undefined) return isoDate;
  const today = todayIso === undefined ? new Date() : (parseStrictIsoDate(todayIso) ?? dt);
  return formatUtcIso(stepper(dt, today));
}

/** Resolves a keyboard event to a Sovereign UI shortcut action ID, or null if unmatched. */
export function matchKeyboardShortcut(ev: {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey?: boolean;
  readonly key: string;
}): string | null {
  // Browser hard-reload is Ctrl/Cmd+Shift+R; never treat Shift chords as app shortcuts.
  if (ev.shiftKey === true) return null;
  if (!ev.ctrlKey && !ev.metaKey) return null;
  return SHORTCUT_ACTION_MAP.get(ev.key.toLowerCase()) ?? null;
}

/** Filters command-palette items by case-insensitive substring match over label & keywords. */
export function filterCommandPalette<T extends { readonly label: string; readonly keywords?: string }>(
  items: readonly T[],
  query: string,
): readonly T[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return items;
  return items.filter((item) => {
    const hay = `${item.label} ${item.keywords ?? ''}`.toLowerCase();
    return hay.includes(needle);
  });
}

/** Toggles between daylight ('light') and dark ('dark') themes. */
export function nextTheme(current: 'light' | 'dark'): 'light' | 'dark' {
  return current === 'dark' ? 'light' : 'dark';
}
