import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTurnstileSecret, verifyTurnstileToken } from './turnstile';

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test('getTurnstileSecret needs both keys', () => {
  assert.equal(
    getTurnstileSecret({ TURNSTILE_SECRET_KEY: ' s ', NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'k' }),
    's',
  );
  assert.equal(getTurnstileSecret({ TURNSTILE_SECRET_KEY: 's' }), null);
  assert.equal(getTurnstileSecret({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'k' }), null);
  assert.equal(
    getTurnstileSecret({ TURNSTILE_SECRET_KEY: '  ', NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'k' }),
    null,
  );
  assert.equal(
    getTurnstileSecret({ TURNSTILE_SECRET_KEY: 's', NEXT_PUBLIC_TURNSTILE_SITE_KEY: ' ' }),
    null,
  );
  assert.equal(getTurnstileSecret({}), null);
});

test('verifyTurnstileToken returns valid and invalid from the response', async () => {
  const ok = fakeFetch(() => json({ success: true }));
  assert.equal(await verifyTurnstileToken('sec', 'tok', '203.0.113.7', ok.impl), 'valid');
  const bad = fakeFetch(() => json({ success: false }));
  assert.equal(await verifyTurnstileToken('sec', 'tok', '203.0.113.7', bad.impl), 'invalid');
});

test('verifyTurnstileToken posts secret, response and remoteip', async () => {
  const f = fakeFetch(() => json({ success: true }));
  await verifyTurnstileToken('sec', 'tok', '203.0.113.7', f.impl);
  assert.equal(f.calls[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(f.calls[0].init.method, 'POST');
  const body = f.calls[0].init.body as URLSearchParams;
  assert.equal(body.get('secret'), 'sec');
  assert.equal(body.get('response'), 'tok');
  assert.equal(body.get('remoteip'), '203.0.113.7');
});

test('verifyTurnstileToken omits remoteip for unknown', async () => {
  const f = fakeFetch(() => json({ success: true }));
  await verifyTurnstileToken('sec', 'tok', 'unknown', f.impl);
  assert.equal((f.calls[0].init.body as URLSearchParams).has('remoteip'), false);
});

test('verifyTurnstileToken is unavailable on 500, bad JSON, or a throw', async () => {
  const s500 = fakeFetch(() => json({ success: true }, 500));
  assert.equal(await verifyTurnstileToken('sec', 'tok', 'x', s500.impl), 'unavailable');
  const badJson = fakeFetch(() => new Response('not json', { status: 200 }));
  assert.equal(await verifyTurnstileToken('sec', 'tok', 'x', badJson.impl), 'unavailable');
  const boom = fakeFetch(() => {
    throw new Error('down');
  });
  assert.equal(await verifyTurnstileToken('sec', 'tok', 'x', boom.impl), 'unavailable');
});

test('verifyTurnstileToken with an empty token never calls fetch', async () => {
  const f = fakeFetch(() => json({ success: true }));
  assert.equal(await verifyTurnstileToken('sec', '', '203.0.113.7', f.impl), 'invalid');
  assert.equal(f.calls.length, 0);
});
