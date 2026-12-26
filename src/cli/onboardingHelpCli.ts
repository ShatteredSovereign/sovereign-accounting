/**
 * CLI handlers for Guided Onboarding, Read-Only Legacy Archive Mapping,
 * Fail-Closed IRC §7216 Cloud-AI Gate, and Isolated Offline Help Wiki.
 */
import { resolve } from 'node:path';
import { getHelpArticle, listHelpArticles, searchHelpWiki } from '../help-wiki/index.ts';
import {
  acknowledgeSection7216,
  evaluateArchiveAiAccess,
  initOnboarding,
  isValidBusinessPreset,
  loadOnboardingState,
  mapLegacyArchiveInOnboarding,
  recordClient7216Consent,
  revokeClient7216Consent,
} from '../onboarding/index.ts';
import { UsageError, json, table, type Ctx, type Io } from './context.ts';

function strOpt(opts: Ctx['opts'], key: string): string {
  const v = opts[key];
  return typeof v === 'string' ? v.trim() : '';
}

function needOpt(opts: Ctx['opts'], key: string, hint: string): string {
  const v = strOpt(opts, key);
  if (v.length === 0) throw new UsageError(`missing --${key} ${hint}`);
  return v;
}

function dataDirOf(opts: Ctx['opts']): string {
  return resolve(strOpt(opts, 'data-dir') || strOpt(opts, 'dir') || '.');
}

/** Handles `sa onboarding status`. */
export function onboardingStatusNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const state = loadOnboardingState(dataDirOf(opts));
  io.out(
    opts.json
      ? json(state)
      : `Preset: ${state.presetId} | Steps: ${state.completedSteps.join(',') || 'none'} | §7216 Ack: ${String(state.section7216Acknowledged)} | Consents: ${String(state.consents.length)}`,
  );
  return 0;
}

/** Handles `sa onboarding init`. */
export function onboardingInitNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const presetRaw = strOpt(opts, 'preset') || 'small_business';
  if (!isValidBusinessPreset(presetRaw)) {
    throw new UsageError(`invalid --preset "${presetRaw}"`);
  }
  const backupDir = strOpt(opts, 'backup-dir');
  const signingKeyId = strOpt(opts, 'signing-key-id');
  const ack = opts['ack-7216'] === true;
  const state = initOnboarding(dataDirOf(opts), {
    presetId: presetRaw,
    ...(backupDir ? { backupDir } : {}),
    ...(signingKeyId ? { signingKeyId } : {}),
    ...(ack ? { acknowledge7216: true, acknowledgedBy: strOpt(opts, 'as') || 'owner' } : {}),
  });
  io.out(opts.json ? json(state) : `Saved onboarding preset=${state.presetId} in ${state.dataDir}/onboarding.json`);
  return 0;
}

function formatArchiveSummary(m: ReturnType<typeof loadOnboardingState>['archiveMapping']): string {
  if (m === undefined) return 'No archive mapped.';
  return `Mapped read-only archive ${m.archiveRootDir}: matched=${String(m.matchedFolders.length)}, ambiguous=${String(m.ambiguousFolders.length)}, unmatched=${String(m.unmatchedFolders.length)}`;
}

/** Handles `sa onboarding map-archive <archiveDir>`. */
export function onboardingMapArchiveNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const archiveDir = args[0]?.trim() || strOpt(opts, 'archive-dir');
  if (archiveDir.length === 0) throw new UsageError('missing <archiveDir> or --archive-dir');
  const pattern = strOpt(opts, 'pattern');
  const state = mapLegacyArchiveInOnboarding(dataDirOf(opts), archiveDir, pattern ? { customPattern: pattern } : {});
  io.out(opts.json ? json(state.archiveMapping) : formatArchiveSummary(state.archiveMapping));
  return 0;
}

function optEntry(key: string, value: string): Record<string, string> {
  return value.length > 0 ? { [key]: value } : {};
}

function runConsentGrant(dataDir: string, opts: Ctx['opts'], io: Io): number {
  const clientUuid = needOpt(opts, 'client', '<clientUuid>');
  const provider = needOpt(opts, 'provider', '<provider>');
  const state = recordClient7216Consent(dataDir, {
    clientUuid,
    provider,
    grantedBy: strOpt(opts, 'as') || 'owner',
    ...optEntry('downstreamProvider', strOpt(opts, 'downstream')),
    ...optEntry('expiresAt', strOpt(opts, 'expires-at')),
    ...optEntry('note', strOpt(opts, 'note')),
  });
  io.out(opts.json ? json(state) : `Recorded §7216 consent for ${clientUuid} on ${provider}`);
  return 0;
}

function runConsentRevoke(dataDir: string, opts: Ctx['opts'], io: Io): number {
  const clientUuid = needOpt(opts, 'client', '<clientUuid>');
  const provider = needOpt(opts, 'provider', '<provider>');
  const state = revokeClient7216Consent(dataDir, {
    clientUuid,
    provider,
    ...optEntry('downstreamProvider', strOpt(opts, 'downstream')),
  });
  io.out(opts.json ? json(state) : `Revoked §7216 consent for ${clientUuid} on ${provider}`);
  return 0;
}

/** Handles `sa onboarding consent`. */
export function onboardingConsentNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const dataDir = dataDirOf(opts);
  if (opts['ack-7216'] === true && strOpt(opts, 'client').length === 0) {
    const state = acknowledgeSection7216(dataDir, strOpt(opts, 'as') || 'owner');
    io.out(opts.json ? json(state) : `Recorded firm IRC §7216 acknowledgment by ${state.section7216AcknowledgedBy ?? 'owner'}`);
    return 0;
  }
  return opts['revoke'] === true ? runConsentRevoke(dataDir, opts, io) : runConsentGrant(dataDir, opts, io);
}

/** Handles `sa onboarding check-ai-access`. */
export function onboardingCheckAiAccessNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const clientUuid = needOpt(opts, 'client', '<clientUuid>');
  const provider = needOpt(opts, 'provider', '<provider>');
  const downstream = strOpt(opts, 'downstream');
  const state = loadOnboardingState(dataDirOf(opts));
  const decision = evaluateArchiveAiAccess(state, {
    clientUuid,
    provider,
    ...(downstream ? { downstreamProvider: downstream } : {}),
  });
  io.out(opts.json ? json(decision) : `${decision.allowed ? 'ALLOWED' : 'BLOCKED'} [${decision.reasonCode}]: ${decision.reason}`);
  return decision.allowed ? 0 : 1;
}

/** Handles `sa help-wiki list`. */
export function helpWikiListNoBooks(_args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const articles = listHelpArticles();
  io.out(
    opts.json
      ? json({ isolated: true, articles })
      : table(['id', 'slug', 'category', 'title'], articles.map((a) => [a.id, a.slug, a.category, a.title])),
  );
  return 0;
}

/** Handles `sa help-wiki read <slug-or-id>`. */
export function helpWikiReadNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const slug = args[0]?.trim() ?? '';
  if (slug.length === 0) throw new UsageError('missing <slug-or-id>');
  const article = getHelpArticle(slug);
  if (article === null) {
    io.err(`Help article not found: ${slug}`);
    return 1;
  }
  io.out(opts.json ? json({ isolated: true, article }) : article.bodyMarkdown);
  return 0;
}

/** Handles `sa help-wiki search <query>`. */
export function helpWikiSearchNoBooks(args: readonly string[], opts: Ctx['opts'], io: Io): number {
  const query = args.join(' ').trim();
  if (query.length === 0) throw new UsageError('missing <query>');
  const limitRaw = strOpt(opts, 'limit');
  const limit = limitRaw.length > 0 ? Number(limitRaw) : undefined;
  const result = searchHelpWiki(query, limit);
  io.out(
    opts.json
      ? json(result)
      : result.hits.length === 0
        ? `No help articles matched "${query}".`
        : table(['score', 'id', 'slug', 'title'], result.hits.map((h) => [String(h.score), h.article.id, h.article.slug, h.article.title]), [0]),
  );
  return 0;
}
