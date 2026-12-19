# Feedback button and form: implementation plan

Spec: [issue #52](https://github.com/Gal-Gilor/fabled-campaigns/issues/52). This plan turns the spec into tasks
that subagents can run without extra context. Where this plan and the issue differ, this plan wins: it
was written after reading the code, and section 9 lists the differences.

## 1. How to run this plan

One orchestrator (the main session) runs the plan. Subagents do the coding.

### Agent settings

| Setting | Value |
|---|---|
| Tool | `Agent` |
| `subagent_type` | `general-purpose` |
| `model` | `sonnet` |
| `run_in_background` | `true` for tasks in the same phase, so they run in parallel |
| `description` | The task name, for example `Task A: feedback core lib` |
| `prompt` | The task's prompt block, copied verbatim from this file |

Every subagent starts with no memory of this conversation. Each prompt therefore tells it to read
section 2 (rules) and section 3 (contracts) of this file before its own task section.

### Phases

| Phase | Tasks (parallel within a phase) | Depends on |
|---|---|---|
| 0 | Setup, run by the orchestrator | Nothing |
| 1 | A (core lib and config), B (alert and Turnstile libs), C (database) | Phase 0 |
| 2 | D (API routes), E (button and form UI), F (admin page), G (docs) | Phase 1 committed |
| 3 | H (static checks and build), I (visual QA) | Phase 2 committed |
| 4 | J (review against acceptance criteria), then fixes | Phase 3 |

### Orchestrator loop for each phase

1. Launch every task in the phase in one message, all with `run_in_background: true`.
2. Wait for all of them to report. Do not start the next phase early: phase 2 code imports phase 1 code.
3. Check each report against the task's "Done when" list. Run `git status` and confirm that each agent
   touched only the files it owns (section 2, rule 1).
4. Run `npx tsc --noEmit && npm run lint && npm test` once for the whole phase.
5. If a task failed, send its agent the failing output with `SendMessage` and ask for a fix. After two
   failed fix rounds, fix it yourself.
6. Commit the phase: `git add <the phase's files> && git commit -m "<phase summary>"`. One commit per
   phase keeps a bad phase easy to revert.
7. Push to the working branch only after phase 4. Open a pull request only if the user asks.

## 2. Rules for every agent

1. File ownership. Create or edit only the files your task lists. If you think another file needs a
   change, stop and say so in your report instead of editing it. Tasks in a phase run at the same time
   in the same working tree, so editing another task's file breaks that task.
2. No new npm dependencies. `zod` (v4.3.6) is installed through other packages and already imported
   directly by `app/api/transcribe/route.ts` and `app/api/settings/route.ts`. Import it the same way:
   `import { z } from 'zod';`.
3. Style: follow `.prettierrc` (single quotes, semicolons, 2-space indent, width 100, trailing commas,
   `arrowParens: avoid`). Run `npx prettier --write <your files>` before reporting. Use `@/` imports
   for root paths (`@/db`, `@/auth`) and relative imports inside `app/` where nearby files do.
4. Match nearby code. Before writing a file, open the file named as its pattern in your task and copy
   its structure: error handling, response shapes, comment density.
5. Optional settings never break anything. Read optional env vars (`ADMIN_EMAILS`, `RESEND_API_KEY`,
   `FEEDBACK_NOTIFY_TO`, `FEEDBACK_NOTIFY_FROM`, `TURNSTILE_SECRET_KEY`,
   `NEXT_PUBLIC_TURNSTILE_SITE_KEY`) inside the function that needs them, never at module load. Never
   `throw` because one is missing, empty, or only partly set. Treat whitespace-only values as missing.
6. Tests use `node:test` and `node:assert/strict`, live in `app/lib/*.test.ts` (the only folder
   `npm test` runs), and never touch the database or the network. Pass a fake `fetch` into functions
   that call external services. Pattern: `app/lib/rateLimit.test.ts`.
7. Files under `app/lib/` that tests import must not import `@/db`, `@/auth`, or `next/*`. `auth.ts`
   throws at import time when `DATABASE_URL_UNPOOLED` is unset, which would crash the test run.
8. Never put the owner's email, an API key, or any real secret in code, tests, comments, or docs. Use
   `owner@example.com` and `re_test_key` in tests.
9. Treat feedback messages as untrusted text. No `dangerouslySetInnerHTML`, no Markdown rendering, no
   HTML in emails.
10. Before reporting, run `npx tsc --noEmit`, `npm run lint`, and `npm test`, and paste the last lines
    of each. Lint warnings that existed before your change are fine. New errors are not.
11. Your report must list: files created, files changed, command output, and any change from this
    plan with the reason.

## 3. Shared contracts

These are the exact names and shapes that tasks running in parallel rely on. Do not rename anything. If
a contract seems wrong, implement it as written and flag it in the report.

### 3.1 `app/lib/config.ts` additions (Task A)

Add after the transcribe constants:

```ts
// Feedback form. All feedback counters must use the same window as every other
// rate_limits key: incrementRateLimit deletes all rows from earlier windows
// whenever any key starts a new window, so a longer window would reset hourly.
export const FEEDBACK_API_PATH = '/api/feedback';
export const FEEDBACK_MAX_BYTES = 16 * 1024;
export const FEEDBACK_RATE_WINDOW_MS = TRANSCRIBE_RATE_WINDOW_MS;
export const FEEDBACK_USER_LIMIT_PER_WINDOW = 10;
export const FEEDBACK_GUEST_LIMIT_PER_WINDOW = 3;
export const FEEDBACK_GLOBAL_LIMIT_PER_WINDOW = 200;
export const FEEDBACK_NOTIFY_LIMIT_PER_WINDOW = 20;
export const FEEDBACK_ADMIN_PAGE_SIZE = 100;
```

### 3.2 `app/lib/feedback.ts` (Task A)

```ts
export const FEEDBACK_KINDS = ['suggestion', 'bug', 'question', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string>; // Suggestion, Bug, Question, Other

export const FEEDBACK_STATUSES = ['new', 'read', 'archived'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_MESSAGE_MIN = 10;
export const FEEDBACK_MESSAGE_MAX = 2000;

// kind: enum. message: trimmed, 10..2000 chars.
// email: optional; trimmed; '' or whitespace becomes undefined; else z.email(), max 254.
// pagePath: optional; must start with '/'; max 300.
// website: optional string (honeypot), max 500.
// turnstileToken: optional string, max 2048.
export const feedbackSubmitSchema: z.ZodType<...>;
export type FeedbackSubmit = z.infer<typeof feedbackSubmitSchema>;

export const feedbackStatusSchema; // z.object({ status: z.enum(FEEDBACK_STATUSES) })

export const FEEDBACK_GLOBAL_KEY = 'feedback:global';
export const FEEDBACK_NOTIFY_KEY = 'feedback-notify:global';
export function feedbackRateLimitKey(userId: string | null, ip: string): string;
// 'feedback:user:<id>' or 'feedback:ip:<ip>'

// Comma-separated list, trimmed, case-insensitive. false when either side is
// missing or empty. Never throws.
export function isAdminEmail(email: string | null | undefined, adminEmails: string | undefined): boolean;

// true only for 'application/json', with or without '; charset=...'.
export function isJsonContentType(value: string | null): boolean;

// Origin header's host must equal x-forwarded-host, falling back to host.
// false when Origin is missing or unparsable.
export function isSameOrigin(headers: Headers): boolean;

// false for '/chat', '/chat/...', '/admin', '/admin/...'; true elsewhere.
export function showFixedFeedbackButton(pathname: string): boolean;
```

### 3.3 `app/lib/feedbackNotify.ts` (Task B)

No imports from `config.ts` or `feedback.ts`, so Task B does not wait on Task A.

```ts
export interface NotifyConfig { apiKey: string; to: string; from: string }

// Reads RESEND_API_KEY, FEEDBACK_NOTIFY_TO, FEEDBACK_NOTIFY_FROM. Values are trimmed.
// Lists the names of missing or empty ones. Never throws.
export function getNotifyConfig(
  env?: Record<string, string | undefined>, // default process.env
): { ok: true; config: NotifyConfig } | { ok: false; missing: string[] };

export interface AlertInput {
  kindLabel: string;         // 'Bug'
  message: string;
  pagePath: string | null;
  signedIn: boolean;
  email: string | null;
  receivedAt: number;        // epoch ms
  adminUrl: string;          // 'https://www.fabledcampaigns.com/admin/feedback'
}

// '[Feedback] Bug: <first 60 chars>'. Runs of whitespace, including \r and \n,
// collapse to one space. Adds '...' only when the message was cut.
export function buildAlertSubject(input: AlertInput): string;

// Exactly this layout ('(none)' for a missing page or email, time in UTC as
// 'YYYY-MM-DD HH:mm UTC'):
// Type: Bug
// Page: /wiki/monsters/owlbear
// Signed in: yes
// Email: (none)
// Received: 2026-12-18 14:05 UTC
//
// <message>
//
// Review: <adminUrl>
export function buildAlertBody(input: AlertInput): string;

// POST https://api.resend.com/emails with headers Authorization: Bearer <apiKey>
// and Content-Type: application/json, body { from, to: [to], subject, text }.
// No reply_to. Timeout with AbortSignal.timeout(timeoutMs). Never throws:
// a non-2xx status, network error, or timeout returns { ok: false, reason }.
// reason is 'http-<status>', 'timeout', or 'network'. Never include the message
// text or the API key in reason.
export async function sendFeedbackAlert(
  config: NotifyConfig,
  input: AlertInput,
  fetchImpl?: typeof fetch,   // default fetch
  timeoutMs?: number,         // default 5000
): Promise<{ ok: true } | { ok: false; reason: string }>;

// Logs '[feedback notify] alerts off: <names> not set' with console.info, at
// most once per server instance (module-level flag).
export function logAlertsOffOnce(missing: string[]): void;
```

### 3.4 `app/lib/turnstile.ts` (Task B)

```ts
// Returns the secret only when BOTH TURNSTILE_SECRET_KEY and
// NEXT_PUBLIC_TURNSTILE_SITE_KEY are non-empty after trimming. Otherwise null,
// meaning the check is off. Never throws.
export function getTurnstileSecret(env?: Record<string, string | undefined>): string | null;

// POST https://challenges.cloudflare.com/turnstile/v0/siteverify with a
// URLSearchParams body: secret, response (the token), and remoteip unless the
// IP is 'unknown'. JSON { success: true } -> 'valid'; { success: false } ->
// 'invalid'; non-2xx, bad JSON, network error, or timeout -> 'unavailable'.
// An empty token returns 'invalid' without calling fetch. Never throws.
export async function verifyTurnstileToken(
  secret: string,
  token: string,
  remoteIp: string,
  fetchImpl?: typeof fetch,
  timeoutMs?: number,         // default 5000
): Promise<'valid' | 'invalid' | 'unavailable'>;
```

### 3.5 Database (Task C)

`db/schema/feedback.ts` exports `feedbackSchema` with the SQL from issue #52 (table `feedback`, index
`feedback_status_created_idx`). In `db/index.ts`:

```ts
export interface FeedbackRow {
  id: string;
  kind: string;
  message: string;
  email: string | null;
  page_path: string | null;
  user_id: string | null;
  status: string;
  created_at: number;          // always a number: wrap with Number(), since Neon can return BIGINT as a string
}

export async function insertFeedback(input: {
  kind: string; message: string; email: string | null; pagePath: string | null; userId: string | null;
}): Promise<FeedbackRow>;      // id = crypto.randomUUID(), created_at = Date.now(), status 'new'

// Newest first. before = created_at cursor for the next page (rows strictly older).
export async function listFeedback(status: string, limit: number, before?: number): Promise<FeedbackRow[]>;

export async function countFeedback(status: string): Promise<number>;   // COUNT(*)::int

// true when a row was updated.
export async function updateFeedbackStatus(id: string, status: string): Promise<boolean>;
```

### 3.6 HTTP contract (Task D implements it; Tasks E and F call it)

`POST /api/feedback`, `Content-Type: application/json`:

```json
{ "kind": "bug", "message": "...", "email": "", "pagePath": "/wiki", "website": "", "turnstileToken": "..." }
```

| Status | Body | Meaning, and what the form shows |
|---|---|---|
| 201 | `{ "ok": true }` | Stored. Show the "Message received" state |
| 200 | `{ "ok": true }` | Honeypot hit, nothing stored. The form shows the same "Message received" state |
| 400 | `{ "error", "reason" }` | Invalid input. Generic error notice |
| 403 | `{ "error", "reason" }` | Foreign origin or failed Turnstile. "Could not verify the request. Try again." and reset the widget |
| 413, 415 | `{ "error", "reason" }` | Generic error notice |
| 429 | `{ "error", "reason" }` | "You've sent several messages recently. Try again in an hour." |
| 503 | `{ "error", "reason" }` | "Feedback is temporarily unavailable. Try again later." |
| 500 or network failure | any | "Could not send your message. Try again in a moment." |

The form shows its own text for each status and ignores the server's `error` string.

`PATCH /api/feedback/<id>` with `{ "status": "read" }` returns 200 `{ "ok": true }`. It returns 404 for
non-admins and unknown ids, 400 for a bad status, and 403 for a foreign origin.

## 4. Phase 0: setup (orchestrator)

1. `git checkout feature/amazing-wozniak-c3y3dg` (or the session's working branch) and `git pull`.
2. `npm ci`.
3. Record the baseline: `npx tsc --noEmit`, `npm run lint`, `npm test`. Save the warning counts, so later
   phases can tell new warnings from old ones.
4. Make sure this file is committed, so subagents read the same version.

## 5. Phase 1

### Task A: core lib and config

Owns: `app/lib/config.ts` (append only), `app/lib/feedback.ts` (new), `app/lib/feedback.test.ts` (new).

Patterns: `app/lib/rateLimit.ts` and `app/lib/rateLimit.test.ts`, `app/lib/campaigns.ts` (body parsing).

Steps:
1. Append the constants in 3.1 to `config.ts`. Change nothing else in the file.
2. Write `feedback.ts` with every export in 3.2. Email preprocessing:
   `z.preprocess(v => (typeof v === 'string' ? v.trim() || undefined : v), z.email().max(254).optional())`.
   Message: `z.string().trim().min(FEEDBACK_MESSAGE_MIN).max(FEEDBACK_MESSAGE_MAX)`.
3. Write tests covering:
   - the schema accepting a minimal valid body
   - the schema rejecting a 9-character message, a 2,001-character message, an unknown kind, a bad email,
     and a `pagePath` without a leading `/`
   - `email: '   '` parsing to `undefined`
   - the rate limit key for a user and for a guest
   - `isAdminEmail` with mixed case, spaces around commas, an empty list, an undefined list, and a null email
   - `isJsonContentType` for `application/json; charset=utf-8`, `text/plain`, and null
   - `isSameOrigin` for matching host, `x-forwarded-host` taking priority, a foreign origin, a missing
     origin, and a garbage origin
   - `showFixedFeedbackButton` for `/`, `/wiki/monsters`, `/chat`, `/chat/sessions`, `/admin/feedback`,
     and `/chatter` (true)

Done when: the 3.2 exports exist with those exact names, the new tests pass, and tsc and lint are clean.

Prompt:

```
You are implementing Task A of the feedback feature in the fabled-campaigns repo (Next.js 16, TypeScript).
Read docs/feedback_feature_plan.md: section 2 (rules), section 3 (contracts), and section 5 "Task A".
Follow them exactly. Only touch the files Task A owns. When finished, report files changed, the
output of `npx tsc --noEmit`, `npm run lint` and `npm test`, and any change from the plan.
```

### Task B: alert and Turnstile libs

Owns: `app/lib/feedbackNotify.ts`, `app/lib/feedbackNotify.test.ts`, `app/lib/turnstile.ts`,
`app/lib/turnstile.test.ts` (all new).

Patterns: `app/lib/rateLimit.test.ts` for tests. Read `app/lib/transcription.ts` for how the codebase
handles external call failures and logging.

Steps:
1. Implement 3.3 and 3.4 exactly. No imports from `config.ts`, `feedback.ts`, `@/db`, `@/auth`, or `next/*`.
2. Tests with a fake `fetch` (a function that records its arguments and returns
   `new Response(JSON.stringify(...), { status })`, or throws):
   - `getNotifyConfig` with all three set, one missing, one whitespace-only, and none, checking `missing`
   - Subject: under and over 60 characters, newlines and tabs collapsed, the `...` suffix only when cut
   - Body: the exact layout with an email and page, and `(none)` for both; the UTC time formatting
     for a fixed timestamp
   - `sendFeedbackAlert`:
     - sends the right URL, method, auth header, and JSON body
     - has no `reply_to` key
     - returns `{ ok: false, reason: 'http-500' }` on a 500
     - returns `network` when fetch throws
     - returns `timeout` when fetch rejects with an `AbortError` or `TimeoutError`
   - `logAlertsOffOnce` logs once across two calls (stub `console.info`)
   - `getTurnstileSecret`: both set returns the secret; either missing or blank returns null
   - `verifyTurnstileToken`:
     - valid, invalid, a 500, bad JSON, and a throw
     - the empty token never calls fetch
     - `remoteip` is omitted for `unknown`

Done when: the exports match 3.3 and 3.4, the tests pass, and tsc and lint are clean.

Prompt:

```
You are implementing Task B of the feedback feature in the fabled-campaigns repo (Next.js 16, TypeScript).
Read docs/feedback_feature_plan.md: section 2 (rules), section 3 (contracts), and section 5 "Task B".
Follow them exactly. Only touch the files Task B owns. Never use a real API key or email address.
When finished, report files changed, the output of `npx tsc --noEmit`, `npm run lint` and `npm test`,
and any change from the plan.
```

### Task C: database

Owns: `db/schema/feedback.ts` (new), `db/migrate.ts`, `db/index.ts` (append only).

Patterns: `db/schema/rate_limits.ts`, `db/schema/campaigns.ts`, and the campaign functions in
`db/index.ts`.

Steps:
1. `db/schema/feedback.ts`: export `feedbackSchema`, a template string holding the `CREATE TABLE IF NOT
   EXISTS feedback` and `CREATE INDEX IF NOT EXISTS feedback_status_created_idx` statements from issue
   #52, with a one-line comment on top like the other schema files.
2. `db/migrate.ts`: import it and add `await pool.query(feedbackSchema);` after `rateLimitsSchema`. It
   must run after `authSchema`, because of the `users` foreign key.
3. `db/index.ts`: append the 3.5 functions using the existing `sql` tagged template. `listFeedback`
   takes the cursor as `(${before ?? null}::bigint IS NULL OR created_at < ${before ?? null})`, or as
   two separate queries if that reads more clearly. Map every row through one function that applies
   `Number(row.created_at)`.
4. No tests: the repo has no database test setup, and `db/` is not covered by `npm test`. tsc must pass.

Done when: the exports match 3.5, the migration is idempotent (all `IF NOT EXISTS`), and tsc and lint are
clean.

Prompt:

```
You are implementing Task C of the feedback feature in the fabled-campaigns repo (Next.js 16, Neon Postgres).
Read docs/feedback_feature_plan.md: section 2 (rules), section 3 (contracts), and section 5 "Task C".
Follow them exactly. Only touch the files Task C owns. Do not run migrations against any database.
When finished, report files changed, the output of `npx tsc --noEmit` and `npm run lint`, and any
change from the plan.
```

## 6. Phase 2

### Task D: API routes

Owns: `app/api/feedback/route.ts`, `app/api/feedback/[id]/route.ts` (both new).

Patterns: `app/api/transcribe/route.ts` (the `fail()` helper, rate limiting, failing closed, logging)
and `app/api/campaigns/[id]/route.ts` (awaiting `params`).

`POST` order. Do every step and keep this order. Cheap checks come first, so floods are rejected
before any database work.

1. `isJsonContentType(req.headers.get('content-type'))` or fail 415 `bad-content-type`.
2. `content-length` missing, not a number, or over `FEEDBACK_MAX_BYTES`: fail 413 `too-large`.
3. `isSameOrigin(req.headers)` or fail 403 `bad-origin`.
4. `const session = await auth(); const userId = session?.user?.id ?? null;`
5. Per-sender limit:
   - Call `incrementRateLimit(feedbackRateLimitKey(userId, clientIp(req.headers)),
     rateLimitWindowStart(Date.now(), FEEDBACK_RATE_WINDOW_MS))`.
   - Over the user or guest limit: 429 `rate-limited`.
   - If the call throws: 503 `rate-limit-unavailable`.
6. Read the body with `await req.text()`. If `new TextEncoder().encode(text).length >
   FEEDBACK_MAX_BYTES`, fail 413, since `content-length` can lie. `JSON.parse` failure: 400 `bad-json`.
   `feedbackSubmitSchema.safeParse` failure: 400 `invalid`.
7. Honeypot: if `website` is a non-empty string after trimming, return 200 `{ ok: true }`. Store nothing,
   send nothing.
8. Turnstile:
   - `const secret = getTurnstileSecret();`
   - If set, `verifyTurnstileToken(secret, data.turnstileToken ?? '', clientIp(req.headers))`.
   - `invalid` fails 403 `turnstile-failed`. `unavailable` fails 503 `turnstile-unavailable`.
9. Global cap:
   - Call `incrementRateLimit(FEEDBACK_GLOBAL_KEY, <same window start>)`.
   - Over `FEEDBACK_GLOBAL_LIMIT_PER_WINDOW`: 503 `busy`. A throw: 503 `rate-limit-unavailable`.
   - It counts only requests that passed every check, so junk traffic cannot use up the cap and lock
     real users out.
10. `insertFeedback({ kind, message, email: email ?? null, pagePath: pagePath ?? null, userId })`. A throw
    returns 500 `db-error`. Log the error name and message only, never the feedback text.
11. Call `after(async () => { ... })`, imported from `next/server`:
    - `getNotifyConfig()`. When off, call `logAlertsOffOnce(missing)` and return.
    - Increment `FEEDBACK_NOTIFY_KEY` in the same window. On a throw, log and return. Over
      `FEEDBACK_NOTIFY_LIMIT_PER_WINDOW`, log `[feedback notify] capped` once per window and return.
    - `sendFeedbackAlert(config, { kindLabel: FEEDBACK_KIND_LABELS[kind], message, pagePath, signedIn:
      userId != null, email, receivedAt: row.created_at, adminUrl })`.
    - `adminUrl`: `new URL('/admin/feedback', req.url).toString()`.
    - On `{ ok: false }`, `console.warn('[feedback notify] failed', reason)`.
    - Wrap the whole callback in try/catch so nothing escapes.
12. Return 201 `{ ok: true }`.

Every failure goes through one `fail(status, reason, error)` helper that logs
`[feedback route] <status> <reason>`, as in the transcribe route. Use these `error` strings:

- 400: `Invalid feedback.`
- 403: `Could not verify the request.`
- 413, 415: `Request rejected.`
- 429: `Too many messages.`
- 503: `Feedback is temporarily unavailable.`
- 500: `Could not save feedback.`

`PATCH /api/feedback/[id]`:

1. `isSameOrigin` or 403.
2. `auth()`, then `isAdminEmail(session?.user?.email, process.env.ADMIN_EMAILS)`, or 404
   `{ error: 'Not found' }`.
3. `await params`.
4. `feedbackStatusSchema.safeParse(await request.json().catch(() => ({})))`, or 400.
5. `updateFeedbackStatus(id, status)`. `false` returns 404.
6. Return 200 `{ ok: true }`.

No tests: route handlers import `@/auth` and `@/db`. All their logic is in the unit-tested libraries
from phase 1.

Done when: both routes compile, the order above is followed exactly, and tsc and lint are clean.

Prompt:

```
You are implementing Task D (API routes) of the feedback feature in the fabled-campaigns repo (Next.js 16).
Phase 1 is done: app/lib/feedback.ts, app/lib/feedbackNotify.ts, app/lib/turnstile.ts, the config
constants and the db functions exist. Read docs/feedback_feature_plan.md: section 2, section 3, and
section 6 "Task D". Follow the POST step order exactly. Only touch the files Task D owns. When
finished, report files changed, the output of `npx tsc --noEmit` and `npm run lint`, and any change
from the plan.
```

### Task E: button and form UI

Owns:
- `app/components/feedback-button.tsx` (new)
- `app/components/feedback-modal.tsx` (new)
- `types/turnstile.d.ts` (new)
- `app/layout.tsx` (one import and one element)
- `app/components/chat.tsx` (a wrapper around the message list plus one element; nothing else)

Patterns: `app/components/settings-modal.tsx` (card, states), `app/components/modal.tsx`
(`ModalOverlay`), and `ToolErrorNotice` in `chat.tsx` (notice style). Visual reference: the "1.
Centered pop-up" and "C. Floating Feedback button" boards on the design canvas linked from issue #52.
The issue's "Look" sections hold every token.

`feedback-button.tsx` (`'use client'`):

- `export default function FeedbackButton({ anchored = false }: { anchored?: boolean })`.
- When `anchored` is false, return `null` if `!showFixedFeedbackButton(usePathname())`, or if the page
  is in an iframe. Check the iframe in a `useEffect` with `window.self !== window.top` inside try/catch,
  as `app/wiki/layout.tsx` does, and start from "hidden" to avoid a flash.
- Fixed placement: `fixed z-40`, right 20px, and bottom `calc(20px + env(safe-area-inset-bottom))`.
  Anchored placement: `absolute z-10 right-4 bottom-4`.
- Pill styles from the issue, with `print:hidden`.
- Under the `md` breakpoint, show the icon only, in a 44px circle. Keep `aria-label="Send feedback"` in
  both sizes, and hide the "Feedback" text visually below `md`.
- Load the modal with `next/dynamic` (`ssr: false`) and render it only while open, so its code
  downloads on the first click.

`feedback-modal.tsx` (`'use client'`, default export `FeedbackModal({ onClose })`):

- Wrap the card in `ModalOverlay`. Fields, states, and copy come from issue #52 ("Form").
- Type pills: `<button type="button" aria-pressed>` items from `FEEDBACK_KINDS` and
  `FEEDBACK_KIND_LABELS`.
- Message: a `<textarea>` with a visible label, `maxLength={FEEDBACK_MESSAGE_MAX}`, and a live counter.
  Send stays disabled until the trimmed length reaches `FEEDBACK_MESSAGE_MIN`.
- Email: `<input type="email">` with a visible label "Email (optional)" and the helper text "Optional.
  Leave it if you'd like a reply." It starts empty and is never prefilled.
- Honeypot: an `<input name="website">` in a wrapper with `aria-hidden="true"`, positioned off-screen
  (`absolute -left-[9999px]`), with `tabIndex={-1}` and `autoComplete="off"`.
- Turnstile, only when `process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY` is non-empty:
  - Write that exact expression; Next.js only inlines literal references.
  - On mount, append `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async>`
    once (skip if `window.turnstile` exists or the script tag is already present).
  - Then call `window.turnstile.render(container, { sitekey, callback, 'expired-callback',
    'error-callback' })` and keep the token in state.
  - Call `turnstile.reset(id)` after a 403, and `turnstile.remove(id)` on unmount.
  - Send stays disabled until a token exists.
  - If the script fails to load, show the generic error and keep the draft.
- Submit: `fetch(FEEDBACK_API_PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body })` with `pagePath: window.location.pathname`. Map statuses to copy using 3.6.
  - Keep the draft on every failure.
  - On 200 or 201, show the "Message received. Thanks for the feedback." state with "Send another"
    (clears the form) and "Close".
- Close button: `aria-label="Close"`, at least 44px. Escape and backdrop clicks are handled by
  `ModalOverlay`.
- Move focus to the message textarea on open.

`types/turnstile.d.ts`: a minimal global `interface Window { turnstile?: { render(el: HTMLElement,
opts: {...}): string; reset(id?: string): void; remove(id?: string): void } }`.

`app/layout.tsx`: import `FeedbackButton` and render `<FeedbackButton />` after `{children}` inside
`SessionProvider`.

`app/components/chat.tsx`: wrap the existing messages `<div className="flex-1 overflow-y-auto px-4 py-6
space-y-4">` in `<div className="relative flex-1 min-h-0 flex flex-col">`. Change the inner div's
`flex-1` to `flex-1 min-h-0` only if needed to keep scrolling working. Add `<FeedbackButton anchored />`
as the wrapper's last child, outside the scrolling div, so it stays put while messages scroll. Change
nothing else in this file.

Done when: tsc and lint are clean, and no other file changed. Task I checks the visuals in phase 3.

Prompt:

```
You are implementing Task E (button and form UI) of the feedback feature in the fabled-campaigns repo
(Next.js 16, React 19, Tailwind 4). Phase 1 is done. Read docs/feedback_feature_plan.md: section 2,
section 3, and section 6 "Task E", and read GitHub issue #52's "Floating button" and "Form" sections
(`gh api repos/Gal-Gilor/fabled-campaigns/issues/52 --jq .body`). Use the CSS variables from
app/globals.css as the issue lists them. In app/components/chat.tsx change only what the task
describes. Only touch the files Task E owns. When finished, report files changed, the output of
`npx tsc --noEmit` and `npm run lint`, and any change from the plan.
```

### Task F: admin page

Owns: `app/admin/feedback/page.tsx`, `app/admin/feedback/feedback-row-actions.tsx`,
`app/admin/layout.tsx` (all new).

Patterns: `app/chat/layout.tsx` (robots metadata), `app/page.tsx` (server component with `auth()`),
`settings-modal.tsx` (client fetch with error state).

- `app/admin/layout.tsx`: `export const metadata = { robots: { index: false, follow: false } }` and
  render the children.
- `page.tsx`: an async server component taking `searchParams: Promise<{ status?: string; before?:
  string }>`.
  - `auth()`, then `isAdminEmail(session?.user?.email, process.env.ADMIN_EMAILS)` or `notFound()`.
  - `status` defaults to `new` and must be one of `FEEDBACK_STATUSES`, otherwise use `new`. `before` is
    parsed as a positive integer, otherwise ignored.
  - Load `listFeedback(status, FEEDBACK_ADMIN_PAGE_SIZE, before)` and `countFeedback('new')`.
- Layout: the same header style as the landing page. Then an `h1` "Feedback (<n> new)" in Cinzel, and
  three filter links (`?status=new`, `read`, `archived`) with the current one highlighted.
- One card per row:
  - date and time (`toLocaleString('en-US', { timeZone: 'UTC' })` plus ` UTC`)
  - a kind badge
  - the page path
  - "Signed in" or "Guest"
  - the message in a `<p className="whitespace-pre-wrap break-words">` as plain text
- When a row has an email, show it with a Copy button (`navigator.clipboard.writeText`), a Reply link
  (`mailto:` with a `subject` of `Re: your Fabled Campaigns feedback`, encoded with
  `encodeURIComponent`), and the note "Replies come from your personal address." in
  `var(--neutral-500)` `text-xs`.
- "Older" link: when exactly `FEEDBACK_ADMIN_PAGE_SIZE` rows came back, link to
  `?status=<s>&before=<last row's created_at>`.
- Empty state: "Nothing here."
- `feedback-row-actions.tsx` (`'use client'`):
  - Copy, plus "Mark read" and "Archive" buttons (whichever don't match the current status).
  - The status buttons `PATCH` `/api/feedback/<id>` and call `router.refresh()` on success.
  - Show an inline error on failure.
  - Buttons are at least 44px tall.

Done when: tsc and lint are clean.

Prompt:

```
You are implementing Task F (admin page) of the feedback feature in the fabled-campaigns repo (Next.js 16).
Phase 1 is done. Read docs/feedback_feature_plan.md: section 2, section 3, and section 6 "Task F",
and GitHub issue #52's "Admin page" section (`gh api repos/Gal-Gilor/fabled-campaigns/issues/52 --jq .body`).
Render feedback text as plain text only. Only touch the files Task F owns. When finished, report
files changed, the output of `npx tsc --noEmit` and `npm run lint`, and any change from the plan.
```

### Task G: docs

Owns: `README.md`, `.env.example`.

- `.env.example`: add a commented "Feedback (all optional)" block with the six variables, empty values,
  and one comment line each saying what turns on when it is set.
- `README.md`:
  - **Features:** a "Feedback" subsection describing the button, the form, the admin page, and the alerts.
  - **Environment variables table:** the six variables, marked "No" in the Required column.
  - **Database table list:** `feedback` and `rate_limits` (the latter is missing today).
  - **API reference:** `POST /api/feedback` and `PATCH /api/feedback/[id]`.
  - **Deployment:** an "Optional feedback setup" list with the owner steps from issue #52 ("Owner
    setup") and the layer 1 edge and spend settings.
  - Keep the README's existing tone: short, factual sentences.
- Nothing else.

Done when: `npx prettier --check README.md` passes, if the repo's prettier settings cover Markdown.

Prompt:

```
You are implementing Task G (docs) of the feedback feature in the fabled-campaigns repo. Read
docs/feedback_feature_plan.md section 2 and section 6 "Task G", and GitHub issue #52
(`gh api repos/Gal-Gilor/fabled-campaigns/issues/52 --jq .body`). Only edit README.md and
.env.example. Never write a real email address or key. Report what you changed.
```

## 7. Phase 3: verification

### Task H: static checks and build

Owns no files. It reports problems and does not fix them.

1. `npx tsc --noEmit`, `npm run lint`, `npm test`. Compare against the phase 0 baseline.
2. Build without real services:
   - Command: `DATABASE_URL=postgresql://u:p@localhost/db DATABASE_URL_UNPOOLED=postgresql://u:p@localhost/db
     AUTH_SECRET=test npx next build`.
   - Skip `npm run build`, which runs the migration first.
   - Report whether the build fails because of the new code, or only because no database is reachable.
3. With the build output in `.next/static`, search the whole client bundle for `RESEND_API_KEY`,
   `FEEDBACK_NOTIFY`, `TURNSTILE_SECRET_KEY`, and `ADMIN_EMAILS`. None may appear. Report any match.
4. Grep the new files for `dangerouslySetInnerHTML`, `throw` near env reads, and `process.env` reads at
   module top level. Report any match.

Prompt:

```
You are Task H (verification) for the feedback feature in the fabled-campaigns repo. Do not edit files.
Read docs/feedback_feature_plan.md section 7 "Task H" and run every step. Report each step's result
with the command output, and list every problem with file and line.
```

### Task I: visual QA

Owns no files. It reports problems and does not fix them.

1. Start the app without real services:
   `DATABASE_URL=postgresql://u:p@localhost/db DATABASE_URL_UNPOOLED=postgresql://u:p@localhost/db
   AUTH_SECRET=test npx next dev -p 3100`. Pages that need the database may error. Guest pages (`/`,
   `/wiki/monsters`, `/chat` as a guest) should render.
2. With Playwright (preinstalled, `require('playwright')`, `chromium.launch()`, `deviceScaleFactor: 1`),
   take screenshots at 1280x800 and at 390x844 (the `iPhone 13` device) of:
   - `/` with the button visible
   - `/` with the form open
   - the form after typing a 12-character message (Send enabled)
   - `/wiki/monsters`
   - `/chat` as a guest, with a 12-line message typed into the composer
3. Submit the form once. With no database, expect the "temporarily unavailable" notice (503 from the
   failing rate limit counter) and the draft kept. That confirms the route fails closed.
4. Check and report:
   - the button never overlaps the chat composer or Send, at both sizes and with the tall message
   - at 390px the button is a 44px icon circle
   - the form fits the screen at 390px without horizontal scrolling
   - focus starts in the textarea
   - Escape closes the form
   - Tab order is pills, message, email, Cancel, Send
   - no button appears inside the wiki modal in the chat
5. Save the screenshots under the scratchpad directory and list their paths in the report.

Prompt:

```
You are Task I (visual QA) for the feedback feature in the fabled-campaigns repo. Do not edit repo
files. Read docs/feedback_feature_plan.md section 7 "Task I" and issue #52's "Floating button" and
"Form" sections, then run every step. Stop the dev server when done. Report each check as pass or
fail with the screenshot path that shows it.
```

## 8. Phase 4: review and finish

### Task J: review

Owns no files. It reports problems and does not fix them.

Compare the diff (`git diff <phase 0 commit>..HEAD`) against every acceptance criterion in issue #52
and every rule in section 2. For each criterion, report:

- met, with file and line
- not met, with what is missing
- can only be checked on a deployed preview (for example, real alert delivery)

Also look for:

- bugs in the POST step order
- env vars read at module load
- unhandled promise rejections in `after()`
- feedback text in logs
- missing `await` on `params` or `searchParams`

Prompt:

```
You are Task J (review) for the feedback feature in the fabled-campaigns repo. Do not edit files.
Read docs/feedback_feature_plan.md (all of it) and GitHub issue #52
(`gh api repos/Gal-Gilor/fabled-campaigns/issues/52 --jq .body`). Review the diff since the commit
before phase 1 (`git log --oneline` shows it). Report every acceptance criterion as met, not met, or
needs a deployed preview, with file and line, then any bugs you found, most severe first.
```

### Orchestrator finish

1. Fix every "not met" item and every bug from Tasks H, I, and J, directly or through a `SendMessage`
   to the agent that owns the file. Re-run tsc, lint, and tests.
2. Commit, then `git push -u origin <branch>`.
3. Report to the user:
   - what was built
   - which acceptance criteria need a Vercel preview to confirm (alert delivery, Turnstile with real
     keys, the admin page with a real sign-in)
   - the owner setup steps they still need to do
4. Open a pull request only if the user asks.

## 9. Differences from issue #52, and other notes

- Global cap position. The issue lists the global cap before the bot checks. This plan counts it after
  the honeypot and Turnstile checks (step 9). Counted earlier, junk requests could use up the 200 per
  hour cap and lock real users out. The cap's purpose, limiting stored rows, is unchanged.
- Body size is checked twice: by `content-length` before any work, and by the real byte length after
  reading, because the header can lie.
- `zod` is used directly but only installed as a dependency of other packages. This feature follows the
  existing routes and does not change `package.json`. Adding `zod` as a direct dependency is a separate,
  one-line change.
- `npm run build` runs `db/migrate.ts` first, so every Vercel build creates the `feedback` table in
  whatever database that deployment points to. Preview deployments that share the production database
  create it there. The SQL is idempotent, so this is safe.
- `chat.tsx` is over 1,300 lines. Task E changes only the message-list wrapper, to keep the diff easy to
  review.

## 10. Acceptance criteria coverage

| Issue #52 criteria group | Built by | Checked by |
|---|---|---|
| Entry point and form | E | I, J |
| Protection (415, 413, 403, 429, 503, honeypot, Turnstile, 400) | A, B, D | A and B tests, J; live checks on a preview |
| Alert | B, D | B tests, J; delivery on a preview |
| Missing configuration | A, B, D, E, F | B tests, H (build), I (dev run with no optional vars), J |
| Admin and privacy | C, D, F | H (bundle search), J; sign-in on a preview |
| Tests, lint, types | All | H |
