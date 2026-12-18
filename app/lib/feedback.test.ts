import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  feedbackRateLimitKey,
  feedbackSubmitSchema,
  isAdminEmail,
  isJsonContentType,
  isSameOrigin,
  showFixedFeedbackButton,
} from './feedback';

const valid = { kind: 'bug', message: 'This is a valid message.' };

test('schema accepts a minimal valid body', () => {
  assert.equal(feedbackSubmitSchema.safeParse(valid).success, true);
});

test('schema rejects bad messages, kinds, emails, and page paths', () => {
  const bad = (patch: object) => feedbackSubmitSchema.safeParse({ ...valid, ...patch }).success;
  assert.equal(bad({ message: 'a'.repeat(9) }), false);
  assert.equal(bad({ message: 'a'.repeat(10) }), true);
  assert.equal(bad({ message: 'a'.repeat(2000) }), true);
  assert.equal(bad({ message: 'a'.repeat(2001) }), false);
  assert.equal(bad({ kind: 'rant' }), false);
  assert.equal(bad({ email: 'not-an-email' }), false);
  assert.equal(bad({ pagePath: 'wiki' }), false);
  assert.equal(bad({ pagePath: '/wiki' }), true);
  assert.equal(bad({ pagePath: '/wiki/monsters/owlbear' }), true);
  assert.equal(bad({ pagePath: '/x\nSigned in: yes' }), false);
  assert.equal(bad({ pagePath: '/x\u0000y' }), false);
});

test('whitespace-only email becomes undefined', () => {
  const result = feedbackSubmitSchema.safeParse({ ...valid, email: '   ' });
  assert.equal(result.success, true);
  assert.equal(result.data?.email, undefined);
});

test('feedbackRateLimitKey keys users by id and guests by IP', () => {
  assert.equal(feedbackRateLimitKey('user-1', '203.0.113.7'), 'feedback:user:user-1');
  assert.equal(feedbackRateLimitKey(null, '203.0.113.7'), 'feedback:ip:203.0.113.7');
});

test('isAdminEmail handles case, spacing, and missing values', () => {
  assert.equal(isAdminEmail('Owner@Example.com', ' a@example.com , owner@example.com '), true);
  assert.equal(isAdminEmail('other@example.com', 'owner@example.com'), false);
  assert.equal(isAdminEmail('owner@example.com', ''), false);
  assert.equal(isAdminEmail('owner@example.com', undefined), false);
  assert.equal(isAdminEmail(null, 'owner@example.com'), false);
});

test('isJsonContentType accepts only JSON', () => {
  assert.equal(isJsonContentType('application/json; charset=utf-8'), true);
  assert.equal(isJsonContentType('application/json'), true);
  assert.equal(isJsonContentType('text/plain'), false);
  assert.equal(isJsonContentType(null), false);
});

test('isSameOrigin compares origin host to the forwarded host', () => {
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(isSameOrigin(h({ origin: 'https://a.example.com', host: 'a.example.com' })), true);
  assert.equal(
    isSameOrigin(
      h({ origin: 'https://a.example.com', host: 'internal', 'x-forwarded-host': 'a.example.com' }),
    ),
    true,
  );
  assert.equal(
    isSameOrigin(
      h({ origin: 'https://internal', host: 'internal', 'x-forwarded-host': 'a.example.com' }),
    ),
    false,
  );
  assert.equal(isSameOrigin(h({ origin: 'https://evil.example', host: 'a.example.com' })), false);
  assert.equal(isSameOrigin(h({ host: 'a.example.com' })), false);
  assert.equal(isSameOrigin(h({ origin: 'garbage', host: 'a.example.com' })), false);
});

test('showFixedFeedbackButton hides on chat and admin only', () => {
  assert.equal(showFixedFeedbackButton('/'), true);
  assert.equal(showFixedFeedbackButton('/wiki/monsters'), true);
  assert.equal(showFixedFeedbackButton('/chat'), false);
  assert.equal(showFixedFeedbackButton('/chat/sessions'), false);
  assert.equal(showFixedFeedbackButton('/admin'), false);
  assert.equal(showFixedFeedbackButton('/admin/feedback'), false);
  assert.equal(showFixedFeedbackButton('/chatter'), true);
});
