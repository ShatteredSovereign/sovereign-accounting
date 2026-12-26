/**
 * Deterministic accounting, CPA, and small-business synonym expansion table.
 * Uses a ReadonlyMap (FM-026) so untrusted query tokens never index a plain JS object.
 */

const RAW_SYNONYMS: readonly (readonly [string, readonly string[]])[] = [
  ['deleted', ['workpaper', 'trash', 'restore', 'revision', 'owner']],
  ['delete', ['workpaper', 'trash', 'restore', 'revision', 'owner']],
  ['ruined', ['workpaper', 'trash', 'restore', 'revision', 'owner']],
  ['lost', ['workpaper', 'trash', 'restore', 'backup', 'recovery']],
  ['trash', ['workpaper', 'restore', 'owner', 'revision']],
  ['restore', ['workpaper', 'trash', 'snapshot', 'backup', 'recovery']],
  ['quickbooks', ['migration', 'alias', 'external', 'import', 'number', 'export']],
  ['qbo', ['migration', 'alias', 'external', 'import', 'export']],
  ['qbd', ['migration', 'alias', 'external', 'import', 'export']],
  ['xero', ['migration', 'alias', 'external', 'export']],
  ['drake', ['alias', 'external', 'tax', 'handoff']],
  ['ultratax', ['alias', 'external', 'tax', 'handoff']],
  ['lacerte', ['alias', 'external', 'tax', 'handoff']],
  ['2fa', ['signing', 'ed25519', 'preparer', 'keyfile', 'rotation']],
  ['sign', ['signing', 'ed25519', 'preparer', 'signoff', 'keyfile', 'ledger']],
  ['signoff', ['signing', 'ed25519', 'preparer', 'keyfile', 'ledger']],
  ['signature', ['signing', 'ed25519', 'preparer', 'keyfile', 'ledger']],
  ['key', ['keyfile', 'ed25519', 'rotation', 'signing', 'preparer']],
  ['rotate', ['rotation', 'keyfile', 'ed25519', 'signing']],
  ['revoke', ['rotation', 'signing', 'consent', '7216']],
  ['kids', ['dependent', 'relationship', 'merge', 'unmerge', 'graph']],
  ['kid', ['dependent', 'relationship', 'merge', 'unmerge', 'graph']],
  ['child', ['dependent', 'relationship', 'merge', 'unmerge', 'graph']],
  ['children', ['dependent', 'relationship', 'merge', 'unmerge', 'graph']],
  ['dependent', ['relationship', 'merge', 'unmerge', 'client', 'graph']],
  ['spouse', ['relationship', 'dependent', 'merge', 'unmerge']],
  ['k1', ['k-1', 'ownership', 'relationship', 'client']],
  ['backup', ['snapshot', 'recovery', 'dpapi', 'vacuum', 'nightly', 'hardware']],
  ['backups', ['snapshot', 'recovery', 'dpapi', 'vacuum', 'nightly', 'hardware']],
  ['ransomware', ['snapshot', 'backup', 'recovery', 'dpapi', 'workpaper']],
  ['dead', ['hardware', 'recovery', 'dpapi', 'rotation', 'backup']],
  ['pc', ['hardware', 'recovery', 'dpapi', 'backup']],
  ['7216', ['irc', 'consent', 'cloud', 'archive', 'compliance', 'openrouter']],
  ['cloud', ['7216', 'consent', 'byok', 'ai', 'ollama', 'local']],
  ['ai', ['byok', 'ollama', 'local', '7216', 'consent', 'routing']],
  ['ollama', ['local', 'byok', 'ai', '7216']],
  ['check', ['printer', 'alignment', 'calibration', 'offset']],
  ['checks', ['printer', 'alignment', 'calibration', 'offset']],
  ['w2', ['w-2', 'printer', 'alignment', 'calibration']],
  ['1099', ['printer', 'alignment', 'calibration', 'construction']],
  ['folder', ['archive', 'mapping', 'ambiguous', 'legacy']],
  ['folders', ['archive', 'mapping', 'ambiguous', 'legacy']],
  ['construction', ['job-costing', 'preset', 'onboarding']],
  ['tax', ['handoff', 'suite', '7216', 'export', 'signing']],
];

/** Readonly lookup map from normalized query token to accounting synonym terms. */
export const HELP_WIKI_SYNONYMS: ReadonlyMap<string, readonly string[]> = new Map(RAW_SYNONYMS);
