import { after, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { incrementRateLimit, insertFeedback } from '@/db';
import { clientIp, rateLimitWindowStart } from '../../lib/rateLimit';
import {
  FEEDBACK_GLOBAL_KEY,
  FEEDBACK_KIND_LABELS,
  FEEDBACK_NOTIFY_KEY,
  feedbackRateLimitKey,
  feedbackSubmitSchema,
  isJsonContentType,
  isSameOrigin,
} from '../../lib/feedback';
import { getNotifyConfig, logAlertsOffOnce, sendFeedbackAlert } from '../../lib/feedbackNotify';
import { getTurnstileSecret, verifyTurnstileToken } from '../../lib/turnstile';
import {
  FEEDBACK_GLOBAL_LIMIT_PER_WINDOW,
  FEEDBACK_GUEST_LIMIT_PER_WINDOW,
  FEEDBACK_MAX_BYTES,
  FEEDBACK_NOTIFY_LIMIT_PER_WINDOW,
  FEEDBACK_RATE_WINDOW_MS,
  FEEDBACK_USER_LIMIT_PER_WINDOW,
} from '../../lib/config';

const ERRORS: Record<number, string> = {
  400: 'Invalid feedback.',
  403: 'Could not verify the request.',
  413: 'Request rejected.',
  415: 'Request rejected.',
  429: 'Too many messages.',
  503: 'Feedback is temporarily unavailable.',
  500: 'Could not save feedback.',
};

// `reason` is a machine code for the browser console and the server log. Never log feedback text.
function fail(status: number, reason: string, detail = '') {
  console.warn(`[feedback route] ${status} ${reason}${detail ? ` ${detail}` : ''}`);
  return NextResponse.json({ error: ERRORS[status] ?? 'Request rejected.', reason }, { status });
}

function describeError(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : 'unknown error';
}

// Window start for which the "capped" line was last logged, so it prints once per window
let cappedLoggedWindow = 0;

export async function POST(req: Request) {
  if (!isJsonContentType(req.headers.get('content-type'))) return fail(415, 'bad-content-type');

  const length = Number(req.headers.get('content-length'));
  if (
    !req.headers.get('content-length') ||
    !Number.isFinite(length) ||
    length > FEEDBACK_MAX_BYTES
  ) {
    return fail(413, 'too-large', `content-length=${req.headers.get('content-length')}`);
  }

  if (!isSameOrigin(req.headers)) return fail(403, 'bad-origin');

  // The session lookup hits the database when a sign-in cookie is present
  let userId: string | null;
  try {
    const session = await auth();
    userId = session?.user?.id ?? null;
  } catch (err) {
    return fail(503, 'session-unavailable', describeError(err));
  }
  const ip = clientIp(req.headers);
  const windowStart = rateLimitWindowStart(Date.now(), FEEDBACK_RATE_WINDOW_MS);

  try {
    const count = await incrementRateLimit(feedbackRateLimitKey(userId, ip), windowStart);
    const limit = userId ? FEEDBACK_USER_LIMIT_PER_WINDOW : FEEDBACK_GUEST_LIMIT_PER_WINDOW;
    if (count > limit) return fail(429, 'rate-limited', `count=${count}`);
  } catch (err) {
    return fail(503, 'rate-limit-unavailable', describeError(err));
  }

  let text: string;
  try {
    text = await req.text();
  } catch {
    return fail(400, 'bad-body');
  }
  if (new TextEncoder().encode(text).length > FEEDBACK_MAX_BYTES) {
    return fail(413, 'too-large', 'body');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail(400, 'bad-json');
  }
  const parsed = feedbackSubmitSchema.safeParse(json);
  if (!parsed.success) return fail(400, 'invalid');
  const { kind, message, email, pagePath, website, turnstileToken } = parsed.data;

  // Honeypot: look successful, store nothing
  if (typeof website === 'string' && website.trim() !== '') {
    return NextResponse.json({ ok: true }, { status: 200 });
  }

  const secret = getTurnstileSecret();
  if (secret) {
    const result = await verifyTurnstileToken(secret, turnstileToken ?? '', ip);
    if (result === 'invalid') return fail(403, 'turnstile-failed');
    if (result === 'unavailable') return fail(503, 'turnstile-unavailable');
  }

  // Counts only requests that passed every check, so junk cannot lock real users out
  try {
    const count = await incrementRateLimit(FEEDBACK_GLOBAL_KEY, windowStart);
    if (count > FEEDBACK_GLOBAL_LIMIT_PER_WINDOW) return fail(503, 'busy', `count=${count}`);
  } catch (err) {
    return fail(503, 'rate-limit-unavailable', describeError(err));
  }

  let row;
  try {
    row = await insertFeedback({
      kind,
      message,
      email: email ?? null,
      pagePath: pagePath ?? null,
      userId,
    });
  } catch (err) {
    return fail(500, 'db-error', describeError(err));
  }

  const adminUrl = new URL('/admin/feedback', req.url).toString();
  after(async () => {
    try {
      const notify = getNotifyConfig();
      if (!notify.ok) {
        logAlertsOffOnce(notify.missing);
        return;
      }
      let count: number;
      try {
        count = await incrementRateLimit(FEEDBACK_NOTIFY_KEY, windowStart);
      } catch (err) {
        console.warn('[feedback notify] counter failed', describeError(err));
        return;
      }
      if (count > FEEDBACK_NOTIFY_LIMIT_PER_WINDOW) {
        if (cappedLoggedWindow !== windowStart) {
          cappedLoggedWindow = windowStart;
          console.warn('[feedback notify] capped');
        }
        return;
      }
      const result = await sendFeedbackAlert(notify.config, {
        kindLabel: FEEDBACK_KIND_LABELS[kind],
        message,
        pagePath: pagePath ?? null,
        signedIn: userId != null,
        email: email ?? null,
        receivedAt: row.created_at,
        adminUrl,
      });
      if (!result.ok) console.warn('[feedback notify] failed', result.reason);
    } catch (err) {
      console.warn('[feedback notify] error', describeError(err));
    }
  });

  return NextResponse.json({ ok: true }, { status: 201 });
}
