import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidMessengerUrl, renderMessage, validateConfig } from '../src/config.js';
import { formatDuration, randomInt } from '../src/scheduler.js';

test('isValidMessengerUrl accepts standard and E2EE Messenger and Facebook URLs', () => {
  assert.equal(isValidMessengerUrl('https://www.messenger.com/t/100001234567890'), true);
  assert.equal(isValidMessengerUrl('https://www.messenger.com/t/100001234567890/'), true);
  assert.equal(isValidMessengerUrl('https://www.messenger.com/e2ee/t/7890123456789012/'), true);
  assert.equal(isValidMessengerUrl('https://messenger.com/t/friend.username'), true);
  assert.equal(isValidMessengerUrl('https://www.facebook.com/messages/t/100001234567890'), true);
  assert.equal(
    isValidMessengerUrl('https://www.facebook.com/messages/e2ee/t/7890123456789012'),
    true
  );
});

test('isValidMessengerUrl rejects invalid or non-thread URLs', () => {
  assert.equal(isValidMessengerUrl('http://www.messenger.com/t/12345'), false);
  assert.equal(isValidMessengerUrl('https://www.messenger.com/'), false);
  assert.equal(isValidMessengerUrl('https://www.facebook.com/profile.php?id=123'), false);
  assert.equal(isValidMessengerUrl('https://example.com/t/12345'), false);
  assert.equal(isValidMessengerUrl('not-a-url'), false);
});

test('renderMessage interpolates {name} and {firstName}', () => {
  const result = renderMessage('Merry Christmas, {firstName}! ({name}) 🎄', {
    name: 'Alex Rivera',
  });
  assert.equal(result, 'Merry Christmas, Alex! (Alex Rivera) 🎄');
});

test('validateConfig normalizes valid config and skips disabled recipients', () => {
  const config = validateConfig({
    sendAt: '2026-12-25T00:00:00+08:00',
    defaultMessage: 'Merry Christmas, {firstName}!',
    recipients: [
      {
        name: 'Alex Rivera',
        threadUrl: 'https://www.messenger.com/t/100001',
        message: 'Custom greeting for {name}!',
      },
      {
        name: 'Sam Cruz',
        threadUrl: 'https://www.messenger.com/e2ee/t/100002',
      },
      {
        name: 'Skipped Friend',
        threadUrl: 'https://www.messenger.com/t/100003',
        enabled: false,
      },
    ],
  });

  assert.equal(config.recipients.length, 2);
  assert.equal(config.recipients[0].message, 'Custom greeting for Alex Rivera!');
  assert.equal(config.recipients[1].message, 'Merry Christmas, Sam!');
  assert.equal(config.warmupSecondsBefore, 60);
});

test('validateConfig rejects missing messages and invalid URLs', () => {
  assert.throws(
    () =>
      validateConfig({
        sendAt: '2026-12-25T00:00:00+08:00',
        recipients: [{ name: 'Alex', threadUrl: 'https://google.com' }],
      }),
    /invalid "threadUrl"/i
  );

  assert.throws(
    () =>
      validateConfig({
        sendAt: '2026-12-25T00:00:00+08:00',
        recipients: [{ name: 'Alex', threadUrl: 'https://www.messenger.com/t/123' }],
      }),
    /has no message/i
  );
});

test('formatDuration formats hours, minutes, and seconds cleanly', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(125_000), '2m 05s');
  assert.equal(formatDuration(3_661_000), '1h 01m 01s');
});

test('randomInt stays within inclusive bounds', () => {
  for (let i = 0; i < 50; i += 1) {
    const val = randomInt(3, 7);
    assert.ok(val >= 3 && val <= 7);
  }
});
