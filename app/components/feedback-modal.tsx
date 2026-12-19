'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ModalOverlay } from './modal';
import { FEEDBACK_API_PATH } from '../lib/config';
import {
  FEEDBACK_KINDS,
  FEEDBACK_KIND_LABELS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_MESSAGE_MIN,
  type FeedbackKind,
} from '../lib/feedback';

const GENERIC_ERROR = 'Could not send your message. Try again in a moment.';
const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function errorCopy(status: number): string {
  if (status === 429) return "You've sent several messages recently. Try again in an hour.";
  if (status === 503) return 'Feedback is temporarily unavailable. Try again later.';
  if (status === 403) return 'Could not verify the request. Try again.';
  return GENERIC_ERROR;
}

export default function FeedbackModal({ onClose }: { onClose: () => void }) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || '';
  const [kind, setKind] = useState<FeedbackKind>('suggestion');
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [token, setToken] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const messageRef = useRef<HTMLTextAreaElement>(null);
  const widgetBoxRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    messageRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    function renderWidget() {
      if (cancelled || widgetIdRef.current || !window.turnstile || !widgetBoxRef.current) return;
      widgetIdRef.current = window.turnstile.render(widgetBoxRef.current, {
        sitekey: siteKey,
        callback: t => setToken(t),
        'expired-callback': () => setToken(''),
        'error-callback': () => {
          setToken('');
          setError(GENERIC_ERROR);
        },
      });
    }

    if (window.turnstile) {
      renderWidget();
    } else {
      let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SRC}"]`);
      if (!script) {
        script = document.createElement('script');
        script.src = TURNSTILE_SRC;
        script.async = true;
        document.head.appendChild(script);
      }
      script.addEventListener('load', renderWidget);
      script.addEventListener('error', () => {
        if (!cancelled) setError(GENERIC_ERROR);
      });
      // The script may already have loaded before this listener was attached.
      timer = setInterval(() => {
        if (window.turnstile) {
          clearInterval(timer);
          renderWidget();
        }
      }, 200);
    }

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = undefined;
    };
  }, [siteKey]);

  const trimmedLength = message.trim().length;
  const canSend =
    !sending && trimmedLength >= FEEDBACK_MESSAGE_MIN && (!siteKey || token.length > 0);

  const submit = useCallback(async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(FEEDBACK_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind,
          message,
          email,
          pagePath: window.location.pathname,
          website,
          turnstileToken: token || undefined,
        }),
      });
      if (res.status === 200 || res.status === 201) {
        setSent(true);
        return;
      }
      setError(errorCopy(res.status));
      // Turnstile tokens are single-use, so any failed attempt needs a fresh one.
      if (siteKey && window.turnstile) {
        setToken('');
        window.turnstile.reset(widgetIdRef.current);
      }
    } catch {
      setError(GENERIC_ERROR);
      if (siteKey && window.turnstile) {
        setToken('');
        window.turnstile.reset(widgetIdRef.current);
      }
    } finally {
      setSending(false);
    }
  }, [canSend, kind, message, email, website, token, siteKey]);

  function reset() {
    setKind('suggestion');
    setMessage('');
    setEmail('');
    setWebsite('');
    setError(null);
    setSent(false);
    setToken('');
    if (siteKey && window.turnstile) window.turnstile.reset(widgetIdRef.current);
    setTimeout(() => messageRef.current?.focus(), 0);
  }

  const inputStyle = {
    border: '1px solid var(--neutral-300)',
    color: 'var(--neutral-900)',
    fontFamily: 'var(--font-roboto), sans-serif',
  };
  const inputClass =
    'w-full rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[var(--primary-blue)] disabled:opacity-60';

  return (
    <ModalOverlay onClose={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        className="relative bg-white rounded-xl w-full max-w-[28rem] mx-4 p-6 max-h-[90vh] overflow-y-auto [@media(max-height:700px)]:p-4 [@media(max-height:700px)]:max-h-[96vh]"
        style={{
          border: '1px solid var(--neutral-200)',
          fontFamily: 'var(--font-roboto), sans-serif',
        }}
      >
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="absolute top-2 right-2 w-11 h-11 flex items-center justify-center rounded-lg cursor-pointer hover:bg-[var(--neutral-100)]"
          style={{ color: 'var(--neutral-500)' }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3 3l10 10M13 3L3 13"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>

        {sent ? (
          <div className="py-4 pr-8">
            <h2
              id="feedback-title"
              className="text-xl font-semibold"
              style={{ fontFamily: 'var(--font-cinzel), serif', color: 'var(--neutral-900)' }}
            >
              Message received
            </h2>
            <p role="status" className="mt-2 text-sm" style={{ color: 'var(--neutral-600)' }}>
              Message received. Thanks for the feedback.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={reset}
                className="min-h-11 px-4 rounded-lg text-sm cursor-pointer hover:bg-[var(--neutral-100)]"
                style={{ color: 'var(--neutral-600)' }}
              >
                Send another
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-11 px-5 rounded-lg text-sm font-medium text-white cursor-pointer"
                style={{ background: 'var(--primary-blue)' }}
              >
                Close
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={e => {
              e.preventDefault();
              void submit();
            }}
          >
            <h2
              id="feedback-title"
              className="text-xl font-semibold pr-8"
              style={{ fontFamily: 'var(--font-cinzel), serif', color: 'var(--neutral-900)' }}
            >
              Send feedback
            </h2>
            <p className="mt-1 text-sm" style={{ color: 'var(--neutral-600)' }}>
              Ideas, bugs, or questions. Every message is read.
            </p>

            <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Type">
              {FEEDBACK_KINDS.map(k => {
                const selected = kind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={selected}
                    disabled={sending}
                    onClick={() => setKind(k)}
                    className="min-h-9 px-3 rounded-full text-sm cursor-pointer disabled:opacity-60"
                    style={{
                      background: selected ? 'var(--pale-blue)' : '#fff',
                      color: selected ? 'var(--primary-blue)' : 'var(--neutral-600)',
                      border: `1px solid ${selected ? 'var(--primary-blue)' : 'var(--neutral-300)'}`,
                    }}
                  >
                    {FEEDBACK_KIND_LABELS[k]}
                  </button>
                );
              })}
            </div>

            <label
              htmlFor="feedback-message"
              className="mt-4 block text-sm font-medium"
              style={{ color: 'var(--neutral-700)' }}
            >
              Message
            </label>
            <textarea
              id="feedback-message"
              ref={messageRef}
              value={message}
              onChange={e => setMessage(e.target.value)}
              maxLength={FEEDBACK_MESSAGE_MAX}
              rows={5}
              disabled={sending}
              // Shorter on short screens (iPhone SE) so Send stays in view without scrolling
              className={`${inputClass} mt-1 resize-y [@media(max-height:700px)]:h-20`}
              style={inputStyle}
            />
            <p className="mt-1 text-xs text-right" style={{ color: 'var(--neutral-500)' }}>
              {message.length} / {FEEDBACK_MESSAGE_MAX}
            </p>

            <label
              htmlFor="feedback-email"
              className="mt-2 block text-sm font-medium"
              style={{ color: 'var(--neutral-700)' }}
            >
              Email (optional)
            </label>
            <input
              id="feedback-email"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              maxLength={254}
              autoComplete="off"
              disabled={sending}
              className={`${inputClass} mt-1`}
              style={inputStyle}
            />
            <p className="mt-1 text-xs" style={{ color: 'var(--neutral-500)' }}>
              Optional. Leave it if you&apos;d like a reply.
            </p>

            <div aria-hidden="true" className="absolute -left-[9999px]">
              <input
                type="text"
                name="website"
                value={website}
                onChange={e => setWebsite(e.target.value)}
                tabIndex={-1}
                autoComplete="off"
              />
            </div>

            {siteKey && <div ref={widgetBoxRef} className="mt-4" />}

            {error && (
              <div
                role="status"
                className="mt-4 rounded-lg px-3 py-2 text-sm"
                style={{
                  background: 'var(--pale-gold)',
                  border: '1px solid var(--accent-gold)',
                  color: 'var(--neutral-900)',
                }}
              >
                {error}
              </div>
            )}

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-11 px-4 rounded-lg text-sm cursor-pointer hover:bg-[var(--neutral-100)]"
                style={{ color: 'var(--neutral-600)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canSend}
                className="min-h-11 px-5 rounded-lg text-sm font-medium text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ background: 'var(--primary-blue)' }}
              >
                {sending ? 'Sending...' : 'Send'}
              </button>
            </div>
          </form>
        )}
      </div>
    </ModalOverlay>
  );
}
