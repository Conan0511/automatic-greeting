import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  isValidMessengerUrl,
  renderMessage,
  stretchName,
  validateConfig,
} from '../src/config.js';
import { normalizeResolvedUrl } from '../src/resolve-urls.js';
import { findLatestRunLog, loadFailedRecipientsFromLog } from '../src/retry.js';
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

test('renderMessage interpolates {name}, {firstName}, and {hypeName}', () => {
  const result = renderMessage('Merry Christmassss {hypeName}!! ({firstName} / {name}) 🎄', {
    name: 'Rowy Sordillo',
  });
  assert.equal(result, 'Merry Christmassss Rowyyyyyyy!! (Rowy / Rowy Sordillo) 🎄');
  assert.equal(renderMessage('Hey {hypeName:3}!', { name: 'Sam' }), 'Hey Sammmm!');
  assert.equal(stretchName('ROWY', 3), 'ROWYYYY');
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

test('normalizeResolvedUrl cleans query params and trailing slashes', () => {
  assert.equal(
    normalizeResolvedUrl('https://www.messenger.com/e2ee/t/1127438428909007/?foo=bar#top'),
    'https://www.messenger.com/e2ee/t/1127438428909007'
  );
  assert.equal(
    normalizeResolvedUrl('https://www.messenger.com/t/rowyxs/'),
    'https://www.messenger.com/t/rowyxs'
  );
  assert.equal(normalizeResolvedUrl('https://www.messenger.com/login/'), null);
});

test('findLatestRunLog ignores dry-run logs and picks latest live run', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-logs-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'run-scheduled-2026-12-24T16-00-00-000Z.json'), '{}');
    fs.writeFileSync(path.join(tmpDir, 'run-dry-run-2026-12-30T10-00-00-000Z.json'), '{}');
    fs.writeFileSync(path.join(tmpDir, 'run-now-2026-12-25T00-05-00-000Z.json'), '{}');

    const latest = findLatestRunLog(tmpDir);
    assert.equal(path.basename(latest), 'run-now-2026-12-25T00-05-00-000Z.json');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('loadFailedRecipientsFromLog returns only failed recipients and prefers resolved config URLs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-retry-'));
  const logPath = path.join(tmpDir, 'run-scheduled-test.json');
  try {
    fs.writeFileSync(
      logPath,
      JSON.stringify({
        mode: 'scheduled',
        results: [
          {
            name: 'Already Sent',
            threadUrl: 'https://www.messenger.com/t/sent1',
            message: 'Happy New Year!',
            status: 'sent',
          },
          {
            name: 'Needs Retry',
            threadUrl: 'https://www.messenger.com/t/retry1',
            message: 'Happy New Year!',
            status: 'failed',
            error: 'timeout',
          },
        ],
      })
    );

    const { failedRecipients, sentInLog, totalInLog } = loadFailedRecipientsFromLog(logPath, [
      {
        name: 'Needs Retry',
        threadUrl: 'https://www.messenger.com/e2ee/t/999888777',
        message: 'Updated message',
      },
    ]);

    assert.equal(totalInLog, 2);
    assert.equal(sentInLog, 1);
    assert.equal(failedRecipients.length, 1);
    assert.equal(failedRecipients[0].name, 'Needs Retry');
    assert.equal(failedRecipients[0].threadUrl, 'https://www.messenger.com/e2ee/t/999888777');
    assert.equal(failedRecipients[0].message, 'Happy New Year!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
