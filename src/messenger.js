import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { LOGS_DIR, PROFILE_DIR } from './config.js';
import { randomInt, sleep } from './scheduler.js';

const COMPOSER_SELECTORS = [
  'div[role="textbox"][contenteditable="true"][aria-placeholder="Message" i]',
  'div[role="textbox"][contenteditable="true"][aria-label*="Write to" i]',
  'div[role="textbox"][contenteditable="true"][aria-label*="Message" i]',
  'div[role="textbox"][contenteditable="true"][aria-placeholder*="Aa" i]',
  'div[role="main"] div[role="textbox"][contenteditable="true"]',
];

const SEND_BUTTON_SELECTORS = [
  'div[role="button"][aria-label="Press enter to send"]',
  'div[role="button"][aria-label="Send"]',
  'button[aria-label="Send"]',
  'svg[aria-label="Press enter to send"]',
];

/**
 * Launches Chromium with a persistent user data directory so Messenger login,
 * 2FA trust, and E2EE PIN state survive across runs.
 */
export async function launchBrowserContext({
  profileDir = PROFILE_DIR,
  headless = false,
  browserChannel = null,
  executablePath = null,
} = {}) {
  fs.mkdirSync(profileDir, { recursive: true });

  const launchOptions = {
    headless,
    viewport: { width: 1280, height: 860 },
    args: ['--disable-blink-features=AutomationControlled'],
  };

  if (browserChannel) {
    launchOptions.channel = browserChannel;
  }
  if (executablePath) {
    launchOptions.executablePath = executablePath;
  }

  return chromium.launchPersistentContext(profileDir, launchOptions);
}

/**
 * Handles Messenger's "Continue as <Name>" quick-login interstitial screen.
 */
async function clickContinueAsIfPresent(page) {
  const continueAsBtn = page
    .locator(
      'button:has-text("Continue as"), a:has-text("Continue as"), div[role="button"]:has-text("Continue as")'
    )
    .first();

  const visible = await continueAsBtn.isVisible().catch(() => false);
  if (!visible) {
    return false;
  }

  const label = (await continueAsBtn.innerText().catch(() => 'Continue as ...')).trim();
  console.log(`  [info] Messenger quick-login prompt detected; clicking "${label}"...`);
  await continueAsBtn.click();

  // Wait for Messenger to redirect away from the login interstitial and hydrate
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    await sleep(500);
    const currentUrl = page.url().toLowerCase();
    const stillVisible = await continueAsBtn.isVisible().catch(() => false);
    if (!stillVisible && !currentUrl.includes('/login')) {
      await sleep(2000);
      return true;
    }
  }

  return true;
}

/**
 * Detects whether Messenger redirected to a login/checkpoint screen or is
 * blocking the chat behind an End-to-End Encryption PIN dialog.
 */
export async function assertMessengerReady(page) {
  const clickedContinueAs = await clickContinueAsIfPresent(page);

  const url = page.url().toLowerCase();

  if (
    url.includes('/login') ||
    url.includes('/checkpoint') ||
    url.includes('two_step_verification')
  ) {
    throw new Error(
      `Not logged in to Messenger (current URL: ${page.url()}). Run "npm run login" first.`
    );
  }

  const loginInputVisible = await page
    .locator('input[name="email"], input[name="pass"], button[name="login"]')
    .first()
    .isVisible()
    .catch(() => false);

  if (loginInputVisible) {
    throw new Error(
      'Messenger login form detected. Run "npm run login" and sign in before scheduling.'
    );
  }

  const pinPromptVisible = await page
    .locator('text=/enter your pin|restore your chat history|one-time code/i')
    .first()
    .isVisible()
    .catch(() => false);

  if (pinPromptVisible) {
    throw new Error(
      'Messenger is asking for your End-to-End Encryption PIN. Run "npm run login", enter your PIN once, then retry.'
    );
  }

  return { clickedContinueAs };
}

/**
 * If a legacy /t/... link opens a pre-E2EE read-only thread, Messenger shows
 * a "Continue" button that switches to the active /e2ee/t/... conversation.
 */
async function clickE2eeContinueIfPresent(page) {
  const banner = page.locator(
    'text=/before this chat was secured with end-to-end encryption/i'
  );
  const bannerVisible = await banner.first().isVisible().catch(() => false);
  if (!bannerVisible) {
    return false;
  }

  const continueBtn = page
    .locator(
      'div[role="button"]:has-text("Continue"), button:has-text("Continue"), a[role="button"]:has-text("Continue")'
    )
    .last();

  if (await continueBtn.isVisible().catch(() => false)) {
    const beforeUrl = page.url();
    console.log(
      '  [info] Thread migrated to E2EE; clicking "Continue" to switch to active chat...'
    );
    await sleep(1000);
    await continueBtn.click();
    // Wait up to 6s for the URL to switch to /e2ee/t/ or for the banner to disappear
    const switchDeadline = Date.now() + 6000;
    while (Date.now() < switchDeadline) {
      await sleep(300);
      if (page.url() !== beforeUrl && page.url().includes('/e2ee/t/')) {
        await sleep(1500);
        return true;
      }
      const stillVisible = await banner.first().isVisible().catch(() => false);
      if (!stillVisible) {
        await sleep(1000);
        return true;
      }
    }
    return true;
  }

  return false;
}

/**
 * Finds the active chat message composer while avoiding sidebar search boxes.
 */
export async function findComposer(page, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let continueAttempts = 0;
  let lastContinueAttemptAt = 0;

  while (Date.now() < deadline) {
    for (const selector of COMPOSER_SELECTORS) {
      const locator = page.locator(selector);
      const count = await locator.count().catch(() => 0);

      for (let i = 0; i < count; i += 1) {
        const candidate = locator.nth(i);
        const visible = await candidate.isVisible().catch(() => false);
        if (!visible) continue;

        const label = (await candidate.getAttribute('aria-label').catch(() => '')) || '';
        if (/search/i.test(label)) continue;

        return candidate;
      }
    }

    const unavailable = await page
      .locator('text=/this content isn\'t available right now|no chats selected/i')
      .first()
      .isVisible()
      .catch(() => false);
    if (unavailable) {
      throw new Error('Messenger showed "This content isn\'t available right now" or "No chats selected" for this thread.');
    }

    if (
      continueAttempts < 2 &&
      !page.url().includes('/e2ee/t/') &&
      Date.now() - lastContinueAttemptAt >= 7000
    ) {
      const clicked = await clickE2eeContinueIfPresent(page);
      if (clicked) {
        continueAttempts += 1;
        lastContinueAttemptAt = Date.now();
        continue;
      }
    }

    await sleep(300);
  }

  throw new Error(
    'Could not find the Messenger message input box. Confirm the thread URL is valid and your session is logged in.'
  );
}

/**
 * Types text with natural per-character delays while preserving emojis,
 * non-ASCII Unicode, and multi-line Shift+Enter breaks.
 */
export async function typeMultilineMessage(page, composer, message, typingDelayMs, signal) {
  await composer.click();
  await sleep(150, signal);

  const lines = message.replace(/\r\n/g, '\n').split('\n');

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const chars = Array.from(lines[lineIdx]);

    for (const char of chars) {
      const codePoint = char.codePointAt(0) ?? 0;
      if (codePoint >= 32 && codePoint <= 126) {
        await page.keyboard.type(char);
      } else {
        // insertText handles emojis and non-ASCII characters reliably on Linux Chromium
        await page.keyboard.insertText(char);
      }

      const delay = randomInt(typingDelayMs.min, typingDelayMs.max);
      if (delay > 0) {
        await sleep(delay, signal);
      }
    }

    if (lineIdx < lines.length - 1) {
      await page.keyboard.press('Shift+Enter');
      await sleep(randomInt(80, 180), signal);
    }
  }
}

async function waitForComposerToClear(composer, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await composer.innerText().catch(() => '');
    if (!text.trim()) {
      return true;
    }
    await sleep(200);
  }
  return false;
}

async function waitForMessageDelivered(page, message, timeoutMs = 10000) {
  const firstLine = message
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean);

  if (!firstLine) {
    await sleep(3000);
    return true;
  }

  // Use a short prefix without trailing whitespace for robust matching in chat bubbles
  const snippet = firstLine.slice(0, 32);
  const deadline = Date.now() + timeoutMs;
  let sawBubble = false;

  while (Date.now() < deadline) {
    const bubbleCount = await page
      .locator('div[role="main"], div[role="grid"], div[data-scope="messages_table"]')
      .getByText(snippet, { exact: false })
      .count()
      .catch(() => 0);

    if (bubbleCount > 0) {
      sawBubble = true;
      const sendingVisible = await page
        .locator('text=/^Sending$/i')
        .first()
        .isVisible()
        .catch(() => false);
      if (!sendingVisible) {
        // Extra settle time so E2EE network packets flush before navigating or closing
        await sleep(2500);
        return true;
      }
    }

    await sleep(300);
  }

  return sawBubble;
}

async function saveFailureScreenshot(page, recipientName) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const safeName = recipientName.replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'recipient';
  const filePath = path.join(LOGS_DIR, `error-${safeName}-${Date.now()}.png`);
  try {
    await page.screenshot({ path: filePath, fullPage: false });
    return filePath;
  } catch {
    return null;
  }
}

/**
 * Opens a recipient's thread URL, handles "Continue as ..." / E2EE "Continue"
 * prompts, retries once if Messenger flashes "content isn't available", and
 * returns the ready composer locator plus the final resolved URL.
 */
export async function openRecipientThread(page, recipient, { signal } = {}) {
  await page.goto(recipient.threadUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 45000,
  });

  await sleep(1500, signal);
  const { clickedContinueAs } = await assertMessengerReady(page);
  if (clickedContinueAs && !page.url().includes('/t/')) {
    await page.goto(recipient.threadUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await sleep(1500, signal);
    await assertMessengerReady(page);
  }

  let composer;
  try {
    composer = await findComposer(page, 30000);
  } catch (err) {
    if (/content isn't available/i.test(err.message)) {
      console.warn(
        `  [warn] Messenger flashed "content isn't available" for "${recipient.name}"; reloading thread once...`
      );
      await sleep(2500, signal);
      await page.goto(recipient.threadUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });
      await sleep(2500, signal);
      await assertMessengerReady(page);
      composer = await findComposer(page, 30000);
    } else {
      throw err;
    }
  }

  return { composer, resolvedUrl: page.url() };
}

/**
 * Navigates to a recipient's thread and either validates readiness (dryRun)
 * or types and sends the greeting message.
 */
export async function sendGreetingToRecipient(
  page,
  recipient,
  { dryRun = false, typingDelayMs = { min: 25, max: 65 }, signal } = {}
) {
  try {
    const { composer } = await openRecipientThread(page, recipient, { signal });

    if (dryRun) {
      return {
        name: recipient.name,
        threadUrl: recipient.threadUrl,
        message: recipient.message,
        status: 'dry-run-ok',
        checkedAt: new Date().toISOString(),
      };
    }

    const existingDraft = (await composer.innerText().catch(() => '')).trim();
    if (existingDraft) {
      console.warn(
        `  [warn] Existing unsent text found in "${recipient.name}" chat; clearing draft before sending.`
      );
      await composer.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await sleep(150, signal);
    }

    await typeMultilineMessage(page, composer, recipient.message, typingDelayMs, signal);
    await sleep(randomInt(250, 500), signal);

    // Guard against false positives: verify text actually entered the composer before pressing Enter
    let typedText = (await composer.innerText().catch(() => '')).trim();
    if (!typedText) {
      console.warn(
        `  [warn] Composer was empty after typing for "${recipient.name}"; retrying with direct focus + insertText...`
      );
      await composer.focus();
      await composer.click({ force: true });
      await sleep(200, signal);
      const lines = recipient.message.replace(/\r\n/g, '\n').split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        await page.keyboard.insertText(lines[i]);
        if (i < lines.length - 1) {
          await page.keyboard.press('Shift+Enter');
        }
      }
      await sleep(300, signal);
      typedText = (await composer.innerText().catch(() => '')).trim();
    }

    if (!typedText) {
      throw new Error(
        'Message text did not appear in the Messenger composer; refusing to report success.'
      );
    }

    await page.keyboard.press('Enter');
    let cleared = await waitForComposerToClear(composer, 4000);

    if (!cleared) {
      for (const sendSelector of SEND_BUTTON_SELECTORS) {
        const sendBtn = page.locator(sendSelector).first();
        if (await sendBtn.isVisible().catch(() => false)) {
          await sendBtn.click();
          cleared = await waitForComposerToClear(composer, 4000);
          if (cleared) break;
        }
      }
    }

    if (!cleared) {
      throw new Error(
        'Message remained in composer after pressing Enter; Messenger may not have sent it.'
      );
    }

    // Confirm the sent bubble appears in the thread and E2EE sync completes
    const delivered = await waitForMessageDelivered(page, recipient.message, 12000);
    if (!delivered) {
      throw new Error(
        'Composer cleared, but the sent message bubble could not be confirmed in the chat.'
      );
    }

    return {
      name: recipient.name,
      threadUrl: recipient.threadUrl,
      message: recipient.message,
      status: 'sent',
      sentAt: new Date().toISOString(),
    };
  } catch (err) {
    const screenshot = await saveFailureScreenshot(page, recipient.name);
    return {
      name: recipient.name,
      threadUrl: recipient.threadUrl,
      message: recipient.message,
      status: 'failed',
      error: err.message,
      screenshot,
      failedAt: new Date().toISOString(),
    };
  }
}
