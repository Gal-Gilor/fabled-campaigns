import Link from 'next/link';
import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { countFeedback, listFeedback } from '@/db';
import { FEEDBACK_ADMIN_PAGE_SIZE } from '../../lib/config';
import {
  FEEDBACK_KIND_LABELS,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  isAdminEmail,
  type FeedbackKind,
  type FeedbackStatus,
} from '../../lib/feedback';
import FeedbackRowActions from './feedback-row-actions';

const STATUS_LABELS: Record<FeedbackStatus, string> = {
  new: 'New',
  read: 'Read',
  archived: 'Archived',
};

const REPLY_SUBJECT = 'Re: your Fabled Campaigns feedback';

function parseStatus(value: string | undefined): FeedbackStatus {
  return FEEDBACK_STATUSES.find(s => s === value) ?? 'new';
}

function parseBefore(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function kindLabel(kind: string): string {
  return (FEEDBACK_KINDS as readonly string[]).includes(kind)
    ? FEEDBACK_KIND_LABELS[kind as FeedbackKind]
    : kind;
}

export default async function AdminFeedbackPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; before?: string }>;
}) {
  const session = await auth();
  if (!isAdminEmail(session?.user?.email, process.env.ADMIN_EMAILS)) notFound();

  const params = await searchParams;
  const status = parseStatus(params.status);
  const before = parseBefore(params.before);

  const [rows, newCount] = await Promise.all([
    listFeedback(status, FEEDBACK_ADMIN_PAGE_SIZE, before),
    countFeedback('new'),
  ]);
  const lastRow = rows[rows.length - 1];
  const olderHref =
    rows.length === FEEDBACK_ADMIN_PAGE_SIZE && lastRow
      ? `?status=${status}&before=${lastRow.created_at}`
      : null;

  return (
    <>
      <header
        className="flex items-center justify-between px-6 py-4"
        style={{ borderBottom: '1px solid var(--neutral-200)' }}
      >
        <Link
          href="/"
          className="font-semibold transition-opacity hover:opacity-75"
          style={{
            fontFamily: 'var(--font-cinzel), serif',
            color: 'var(--neutral-700)',
            fontSize: '1.5rem',
          }}
        >
          Fabled Campaigns
        </Link>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-8">
        <h1
          className="mb-4 text-2xl font-semibold"
          style={{ fontFamily: 'var(--font-cinzel), serif', color: 'var(--neutral-700)' }}
        >
          Feedback ({newCount} new)
        </h1>
        <nav aria-label="Filter by status" className="mb-6 flex gap-2">
          {FEEDBACK_STATUSES.map(s => (
            <Link
              key={s}
              href={`?status=${s}`}
              aria-current={s === status ? 'page' : undefined}
              className="rounded-full px-4 py-2 text-sm font-medium"
              style={
                s === status
                  ? { background: 'var(--primary-blue)', color: 'white' }
                  : { border: '1px solid var(--neutral-300)', color: 'var(--neutral-700)' }
              }
            >
              {STATUS_LABELS[s]}
            </Link>
          ))}
        </nav>

        {rows.length === 0 ? (
          <p style={{ color: 'var(--neutral-500)' }}>Nothing here.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {rows.map(row => (
              <li
                key={row.id}
                className="rounded-lg p-4"
                style={{ border: '1px solid var(--neutral-200)', background: 'white' }}
              >
                <div
                  className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                  style={{ color: 'var(--neutral-500)' }}
                >
                  <span>
                    {new Date(row.created_at).toLocaleString('en-US', { timeZone: 'UTC' })} UTC
                  </span>
                  <span
                    className="rounded-full px-2 py-0.5 font-medium"
                    style={{ background: 'var(--neutral-100)', color: 'var(--neutral-700)' }}
                  >
                    {kindLabel(row.kind)}
                  </span>
                  <span>{row.page_path ?? '(no page)'}</span>
                  <span>{row.user_id ? 'Signed in' : 'Guest'}</span>
                </div>
                <p
                  className="mb-3 whitespace-pre-wrap break-words"
                  style={{ color: 'var(--neutral-700)' }}
                >
                  {row.message}
                </p>
                {row.email && (
                  <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="break-all" style={{ color: 'var(--neutral-700)' }}>
                      {row.email}
                    </span>
                    <a
                      href={`mailto:${row.email}?subject=${encodeURIComponent(REPLY_SUBJECT)}`}
                      className="font-medium underline"
                      style={{ color: 'var(--primary-blue)' }}
                    >
                      Reply
                    </a>
                    <span className="text-xs" style={{ color: 'var(--neutral-500)' }}>
                      Replies come from your personal address.
                    </span>
                  </div>
                )}
                <FeedbackRowActions id={row.id} status={row.status} email={row.email} />
              </li>
            ))}
          </ul>
        )}

        {olderHref && (
          <div className="mt-6">
            <Link
              href={olderHref}
              className="text-sm font-medium underline"
              style={{ color: 'var(--primary-blue)' }}
            >
              Older
            </Link>
          </div>
        )}
      </main>
    </>
  );
}
