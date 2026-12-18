import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAlertBody,
  buildAlertSubject,
  getNotifyConfig,
  logAlertsOffOnce,
  sendFeedbackAlert,
  type AlertInput,
  type NotifyConfig,
} from './feedbackNotify';

const config: NotifyConfig = {
  apiKey: 're_test_key',
  to: 'owner@example.com',
  from: 'alerts@example.com',
};

const input: AlertInput = {
  kindLabel: 'Bug',
  message: 'The owlbear page is broken',
  pagePath: '/wiki/monsters/owlbear',
  signedIn: true,
  email: 'player@example.com',
  receivedAt: Date.UTC(2026, 11, 18, 14, 5, 59),
  adminUrl: 'https://www.fabledcampaigns.com/admin/feedback',
};

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { impl, calls };
}

test('getNotifyConfig returns the trimmed config when all three are set', () => {
  const r = getNotifyConfig({
    RESEND_API_KEY: ' re_test_key ',
    FEEDBACK_NOTIFY_TO: 'owner@example.com',
    FEEDBACK_NOTIFY_FROM: 'alerts@example.com',
  });
  assert.deepEqual(r, { ok: true, config });
});

test('getNotifyConfig lists missing, blank, and all names', () => {
  const one = getNotifyConfig({ RESEND_API_KEY: 'k', FEEDBACK_NOTIFY_TO: 'a@example.com' });
  assert.deepEqual(one, { ok: false, missing: ['FEEDBACK_NOTIFY_FROM'] });
  const blank = getNotifyConfig({
    RESEND_API_KEY: 'k',
    FEEDBACK_NOTIFY_TO: '   ',
    FEEDBACK_NOTIFY_FROM: 'a@example.com',
  });
  assert.deepEqual(blank, { ok: false, missing: ['FEEDBACK_NOTIFY_TO'] });
  assert.deepEqual(getNotifyConfig({}), {
    ok: false,
    missing: ['RESEND_API_KEY', 'FEEDBACK_NOTIFY_TO', 'FEEDBACK_NOTIFY_FROM'],
  });
});

test('buildAlertSubject keeps short messages whole', () => {
  assert.equal(buildAlertSubject(input), '[Feedback] Bug: The owlbear page is broken');
});

test('buildAlertSubject cuts at 60 characters and adds ... only when cut', () => {
  const exact = 'a'.repeat(60);
  assert.equal(buildAlertSubject({ ...input, message: exact }), `[Feedback] Bug: ${exact}`);
  const long = 'b'.repeat(61);
  assert.equal(
    buildAlertSubject({ ...input, message: long }),
    `[Feedback] Bug: ${'b'.repeat(60)}...`,
  );
});

test('buildAlertSubject collapses newlines and tabs', () => {
  assert.equal(
    buildAlertSubject({ ...input, message: 'line one\r\nline\ttwo\n\n three' }),
    '[Feedback] Bug: line one line two three',
  );
});

test('buildAlertBody uses the exact layout', () => {
  assert.equal(
    buildAlertBody(input),
    [
      'Type: Bug',
      'Page: /wiki/monsters/owlbear',
      'Signed in: yes',
      'Email: player@example.com',
      'Received: 2026-12-18 14:05 UTC',
      '',
      'The owlbear page is broken',
      '',
      'Review: https://www.fabledcampaigns.com/admin/feedback',
    ].join('\n'),
  );
});

test('buildAlertBody shows (none) for a missing page and email', () => {
  const body = buildAlertBody({ ...input, pagePath: null, email: null, signedIn: false });
  assert.match(body, /^Page: \(none\)$/m);
  assert.match(body, /^Email: \(none\)$/m);
  assert.match(body, /^Signed in: no$/m);
});

test('sendFeedbackAlert posts the right request', async () => {
  const f = fakeFetch(() => new Response('{}', { status: 200 }));
  const r = await sendFeedbackAlert(config, input, f.impl);
  assert.deepEqual(r, { ok: true });
  const { url, init } = f.calls[0];
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(init.method, 'POST');
  const headers = init.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer re_test_key');
  assert.equal(headers['Content-Type'], 'application/json');
  const body = JSON.parse(init.body as string);
  assert.deepEqual(body, {
    from: 'alerts@example.com',
    to: ['owner@example.com'],
    subject: buildAlertSubject(input),
    text: buildAlertBody(input),
  });
  assert.equal('reply_to' in body, false);
});

test('sendFeedbackAlert reports http-500 without leaking the message or key', async () => {
  const f = fakeFetch(() => new Response('{}', { status: 500 }));
  const r = await sendFeedbackAlert(config, input, f.impl);
  assert.deepEqual(r, { ok: false, reason: 'http-500' });
});

test('sendFeedbackAlert reports network when fetch throws', async () => {
  const f = fakeFetch(() => {
    throw new TypeError('fetch failed');
  });
  assert.deepEqual(await sendFeedbackAlert(config, input, f.impl), {
    ok: false,
    reason: 'network',
  });
});

test('sendFeedbackAlert reports timeout on AbortError or TimeoutError', async () => {
  for (const name of ['AbortError', 'TimeoutError']) {
    const f = fakeFetch(() => {
      const e = new Error('aborted');
      e.name = name;
      return Promise.reject(e);
    });
    assert.deepEqual(await sendFeedbackAlert(config, input, f.impl), {
      ok: false,
      reason: 'timeout',
    });
  }
});

test('logAlertsOffOnce logs once across two calls', () => {
  const original = console.info;
  const lines: string[] = [];
  console.info = (...args: unknown[]) => {
    lines.push(args.join(' '));
  };
  try {
    logAlertsOffOnce(['RESEND_API_KEY', 'FEEDBACK_NOTIFY_TO']);
    logAlertsOffOnce(['RESEND_API_KEY']);
  } finally {
    console.info = original;
  }
  assert.deepEqual(lines, [
    '[feedback notify] alerts off: RESEND_API_KEY, FEEDBACK_NOTIFY_TO not set',
  ]);
});
