import { z } from 'zod';

export const FEEDBACK_KINDS = ['suggestion', 'bug', 'question', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = {
  suggestion: 'Suggestion',
  bug: 'Bug',
  question: 'Question',
  other: 'Other',
};

export const FEEDBACK_STATUSES = ['new', 'read', 'archived'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_MESSAGE_MIN = 10;
export const FEEDBACK_MESSAGE_MAX = 2000;

export const feedbackSubmitSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  message: z.string().trim().min(FEEDBACK_MESSAGE_MIN).max(FEEDBACK_MESSAGE_MAX),
  email: z.preprocess(
    v => (typeof v === 'string' ? v.trim() || undefined : v),
    z.email().max(254).optional(),
  ),
  // No whitespace or control characters: the path is printed on its own line in the alert email
  pagePath: z
    .string()
    .max(300)
    .regex(/^\/[^\s\p{Cc}]*$/u)
    .optional(),
  // Honeypot: real users never fill this in
  website: z.string().max(500).optional(),
  turnstileToken: z.string().max(2048).optional(),
});
export type FeedbackSubmit = z.infer<typeof feedbackSubmitSchema>;

export const feedbackStatusSchema = z.object({ status: z.enum(FEEDBACK_STATUSES) });

export const FEEDBACK_GLOBAL_KEY = 'feedback:global';
export const FEEDBACK_NOTIFY_KEY = 'feedback-notify:global';

export function feedbackRateLimitKey(userId: string | null, ip: string): string {
  return userId ? `feedback:user:${userId}` : `feedback:ip:${ip}`;
}

export function isAdminEmail(
  email: string | null | undefined,
  adminEmails: string | undefined,
): boolean {
  const target = email?.trim().toLowerCase();
  if (!target || !adminEmails) return false;
  return adminEmails
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(target);
}

export function isJsonContentType(value: string | null): boolean {
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get('origin');
  if (!origin) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const host = headers.get('x-forwarded-host') || headers.get('host');
  return !!host && originHost === host;
}

export function showFixedFeedbackButton(pathname: string): boolean {
  return !/^\/(chat|admin)(\/|$)/.test(pathname);
}
