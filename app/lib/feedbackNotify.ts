// Email alert for new feedback, sent through Resend. Every setting is optional: when one is
// missing the alert is skipped and nothing throws.

export interface NotifyConfig {
  apiKey: string;
  to: string;
  from: string;
}

export interface AlertInput {
  kindLabel: string;
  message: string;
  pagePath: string | null;
  signedIn: boolean;
  email: string | null;
  receivedAt: number;
  adminUrl: string;
}

const RESEND_URL = 'https://api.resend.com/emails';
const SUBJECT_PREVIEW_CHARS = 60;
const DEFAULT_TIMEOUT_MS = 5000;

const ENV_NAMES = [
  ['apiKey', 'RESEND_API_KEY'],
  ['to', 'FEEDBACK_NOTIFY_TO'],
  ['from', 'FEEDBACK_NOTIFY_FROM'],
] as const;

/** Reads the alert settings, listing the names of any that are missing or blank. */
export function getNotifyConfig(
  env: Record<string, string | undefined> = process.env,
): { ok: true; config: NotifyConfig } | { ok: false; missing: string[] } {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const [field, name] of ENV_NAMES) {
    const value = (env[name] ?? '').trim();
    if (value) values[field] = value;
    else missing.push(name);
  }
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, config: { apiKey: values.apiKey, to: values.to, from: values.from } };
}

export function buildAlertSubject(input: AlertInput): string {
  const flat = input.message.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  const preview = chars.slice(0, SUBJECT_PREVIEW_CHARS).join('');
  const cut = chars.length > SUBJECT_PREVIEW_CHARS;
  return `[Feedback] ${input.kindLabel}: ${preview}${cut ? '...' : ''}`;
}

function formatUtc(epochMs: number): string {
  // ISO form is 'YYYY-MM-DDTHH:mm:ss.sssZ'.
  const iso = new Date(epochMs).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function buildAlertBody(input: AlertInput): string {
  return [
    `Type: ${input.kindLabel}`,
    `Page: ${input.pagePath || '(none)'}`,
    `Signed in: ${input.signedIn ? 'yes' : 'no'}`,
    `Email: ${input.email || '(none)'}`,
    `Received: ${formatUtc(input.receivedAt)}`,
    '',
    input.message,
    '',
    `Review: ${input.adminUrl}`,
  ].join('\n');
}

/** Sends the alert. Never throws; the reason never contains the message or the API key. */
export async function sendFeedbackAlert(
  config: NotifyConfig,
  input: AlertInput,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const res = await fetchImpl(RESEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.from,
        to: [config.to],
        subject: buildAlertSubject(input),
        text: buildAlertBody(input),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
    return { ok: true };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, reason: 'timeout' };
    return { ok: false, reason: 'network' };
  }
}

let loggedAlertsOff = false;

export function logAlertsOffOnce(missing: string[]): void {
  if (loggedAlertsOff) return;
  loggedAlertsOff = true;
  console.info(`[feedback notify] alerts off: ${missing.join(', ')} not set`);
}
