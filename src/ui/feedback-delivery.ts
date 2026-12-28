/**
 * Redacted Settings feedback: local preview plus user-initiated delivery to support.
 */
import { redactText } from '../feedback/feedback-redact.ts';
import { readInstalledRelease } from '../support/installed-release.ts';
import { DEFAULT_HTTP_TIMEOUT_MS, readTextLimited, timedRequest, type TimedFetcher } from './http-fetch.ts';

export const DEFAULT_FEEDBACK_URL = 'https://infinitesystems.org/api/feedback';
export const FEEDBACK_RECIPIENT = 'support@infinitesystems.org';

const EMAIL_OK = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const HTTP_OK = 200;
const HTTP_REDIRECT = 300;
const TICKET_RADIX = 36;

/** Preview payload for POST /api/feedback/preview. */
export interface FeedbackPreviewResult {
  readonly redactedTitle: string;
  readonly redactedDescription: string;
  readonly kind: string;
  readonly issueUrl: string;
  readonly telemetrySent: false;
}

/** Delivery payload for POST /api/feedback/submit. */
export type FeedbackSubmitResult =
  | {
      readonly delivered: true;
      readonly ticketId: string;
      readonly redactedTitle: string;
      readonly recipient: typeof FEEDBACK_RECIPIENT;
      readonly telemetrySent: false;
    }
  | {
      readonly delivered: false;
      readonly error: string;
      readonly mailtoFallback: string;
      readonly redactedTitle: string;
      readonly telemetrySent: false;
    };

/** Options for feedback preview/submit. */
export interface FeedbackDeliveryOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetcher?: TimedFetcher;
  readonly timeoutMs?: number;
  readonly platform?: string;
  readonly nodeVersion?: string;
}

/** User-supplied feedback fields. */
export interface FeedbackSubmitInput {
  readonly kind: string;
  readonly title: string;
  readonly description: string;
  readonly replyEmail?: string;
}

/** Strips paths, emails, API keys, license keys, and tokens from feedback text. */
export function redactFeedbackText(raw: string): string {
  const stripped = raw
    .replace(/[A-Za-z]:\\[^\s]+/g, '[REDACTED_PATH]')
    .replace(/\/(?:Users|home|workspace)\/[^\s]+/g, '[REDACTED_PATH]')
    .replace(/\b(?:sk|ghp|gho|xoxb|npm)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\bSOV1\.[A-Za-z0-9._=-]+\.[A-Za-z0-9._=-]+\b/g, '[REDACTED_TOKEN]');
  return redactText(stripped);
}

function feedbackUrl(env: NodeJS.ProcessEnv): string {
  const custom = env['SOVEREIGN_FEEDBACK_URL']?.trim() ?? '';
  return custom !== '' ? custom : DEFAULT_FEEDBACK_URL;
}

function mailtoFallback(title: string, description: string): string {
  const subject = encodeURIComponent(title === '' ? 'Sovereign Accounting feedback' : title);
  return `mailto:${FEEDBACK_RECIPIENT}?subject=${subject}&body=${encodeURIComponent(description)}`;
}

function parseObject(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function ticketField(rec: Record<string, unknown>, key: string): string | null {
  const id = rec[key];
  return typeof id === 'string' && id.trim() !== '' ? id.trim() : null;
}

function ticketFromBody(body: string): string | null {
  const rec = parseObject(body);
  if (rec === null) return null;
  return ticketField(rec, 'ticketId') ?? ticketField(rec, 'id') ?? ticketField(rec, 'ticket');
}

function fallbackTicket(): string {
  return `ISYS-FB-${Date.now().toString(TICKET_RADIX).toUpperCase()}`;
}

function replyEmail(raw: string): string | undefined {
  const trimmed = raw.trim();
  return EMAIL_OK.test(trimmed) ? trimmed : undefined;
}

/** Builds a redacted preview without sending anything. */
export function previewFeedback(input: { readonly kind: string; readonly title: string; readonly description?: string }): FeedbackPreviewResult {
  const kind = input.kind.trim() === '' ? 'general' : input.kind.trim();
  const redactedTitle = redactFeedbackText(input.title.trim());
  const redactedDescription = redactFeedbackText((input.description ?? '').trim());
  const issueUrl = `https://github.com/ShatteredSovereign/sovereign-accounting/issues/new?title=${encodeURIComponent(`[${kind}] ${redactedTitle}`)}`;
  return { redactedTitle, redactedDescription, kind, issueUrl, telemetrySent: false };
}

function failedDelivery(preview: FeedbackPreviewResult, error: string): FeedbackSubmitResult {
  return {
    delivered: false,
    error,
    mailtoFallback: mailtoFallback(preview.redactedTitle, preview.redactedDescription),
    redactedTitle: preview.redactedTitle,
    telemetrySent: false,
  };
}

function buildPayload(preview: FeedbackPreviewResult, input: FeedbackSubmitInput, options: FeedbackDeliveryOptions): Record<string, unknown> {
  const env = options.env ?? {};
  const installed = readInstalledRelease({ env });
  const email = replyEmail(input.replyEmail ?? '');
  return {
    kind: preview.kind,
    title: preview.redactedTitle,
    description: preview.redactedDescription,
    ...(email === undefined ? {} : { replyEmail: email }),
    diagnostics: {
      appVersion: installed.version,
      installerTag: installed.tag,
      platform: options.platform ?? 'unknown',
      nodeVersion: options.nodeVersion ?? 'unknown',
    },
    telemetrySent: false,
  };
}

async function postFeedback(payload: Record<string, unknown>, options: FeedbackDeliveryOptions): Promise<{ status: number; body: string }> {
  const env = options.env ?? {};
  const response = await timedRequest(feedbackUrl(env), {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'sovereign-accounting-feedback' },
    body: JSON.stringify(payload),
    timeoutMs: options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
    redirect: 'error',
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
  });
  return { status: response.status, body: await readTextLimited(response) };
}

function deliveredOk(status: number): boolean {
  return status >= HTTP_OK && status < HTTP_REDIRECT;
}

/**
 * Redacts title and description, attaches non-PII diagnostics, and POSTs to the support endpoint.
 */
export async function submitFeedback(
  input: FeedbackSubmitInput,
  options: FeedbackDeliveryOptions = {},
): Promise<FeedbackSubmitResult> {
  const preview = previewFeedback(input);
  try {
    const posted = await postFeedback(buildPayload(preview, input, options), options);
    if (!deliveredOk(posted.status)) {
      return failedDelivery(preview, `Support server answered with HTTP ${String(posted.status)}`);
    }
    return {
      delivered: true,
      ticketId: ticketFromBody(posted.body) ?? fallbackTicket(),
      redactedTitle: preview.redactedTitle,
      recipient: FEEDBACK_RECIPIENT,
      telemetrySent: false,
    };
  } catch (err) {
    return failedDelivery(preview, err instanceof Error ? err.message : 'Could not reach support');
  }
}
