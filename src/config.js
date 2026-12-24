import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CONFIG_PATH = path.resolve(process.cwd(), 'greetings.json');
export const EXAMPLE_CONFIG_PATH = path.resolve(process.cwd(), 'greetings.example.json');
export const PROFILE_DIR = path.resolve(process.cwd(), '.browser-profile');
export const LOGS_DIR = path.resolve(process.cwd(), 'logs');

const MESSENGER_HOSTS = new Set([
  'messenger.com',
  'www.messenger.com',
  'm.messenger.com',
]);

const FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
]);

/**
 * Validates that a URL points directly to a Messenger conversation thread.
 * Supports both standard (/t/...) and E2EE (/e2ee/t/...) thread URLs on
 * messenger.com and facebook.com/messages.
 */
export function isValidMessengerUrl(urlString) {
  if (typeof urlString !== 'string' || !urlString.trim()) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(urlString.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  if (MESSENGER_HOSTS.has(host)) {
    return /^\/(?:e2ee\/)?t\/[^/]+\/?$/.test(pathname);
  }

  if (FACEBOOK_HOSTS.has(host)) {
    return /^\/messages\/(?:e2ee\/)?t\/[^/]+\/?$/.test(pathname);
  }

  return false;
}

/**
 * Stretches the last letter of a name for casual/hype greetings
 * (e.g. "Rowy" -> "Rowyyyyyyy").
 */
export function stretchName(name, extraChars = 6) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed || extraChars <= 0) {
    return trimmed;
  }

  const chars = Array.from(trimmed);
  const lastChar = chars[chars.length - 1];
  if (!/\p{L}/u.test(lastChar)) {
    return trimmed;
  }

  const isAllCaps = trimmed === trimmed.toUpperCase() && trimmed !== trimmed.toLowerCase();
  const repeatChar = isAllCaps ? lastChar : lastChar.toLowerCase();
  return trimmed + repeatChar.repeat(extraChars);
}

/**
 * Replaces {name}, {firstName}, {hypeName}, {casualName}, and {hypeName:N}
 * placeholders in a message template.
 */
export function renderMessage(template, recipient) {
  const fullName = String(recipient.name ?? '').trim();
  const firstName = fullName.split(/\s+/)[0] || fullName;
  const hypeName = stretchName(firstName, 6);

  return String(template ?? '')
    .replaceAll('{name}', fullName)
    .replaceAll('{firstName}', firstName)
    .replaceAll('{hypeName}', hypeName)
    .replaceAll('{casualName}', hypeName)
    .replace(/\{(?:hypeName|casualName):(\d+)\}/g, (_, count) =>
      stretchName(firstName, Math.min(20, Number(count)))
    )
    .trim();
}

function validateRange(range, fallback, fieldName) {
  const value = range ?? fallback;
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof value.min !== 'number' ||
    typeof value.max !== 'number' ||
    Number.isNaN(value.min) ||
    Number.isNaN(value.max) ||
    value.min < 0 ||
    value.max < value.min
  ) {
    throw new Error(
      `Invalid "${fieldName}": expected { "min": number, "max": number } with 0 <= min <= max.`
    );
  }
  return { min: value.min, max: value.max };
}

/**
 * Validates and normalizes the greetings configuration object.
 */
export function validateConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Config file must contain a JSON object.');
  }

  if (typeof raw.sendAt !== 'string' || !raw.sendAt.trim()) {
    throw new Error('Missing "sendAt" ISO timestamp (e.g. "2026-12-25T00:00:00+08:00").');
  }

  const sendAtDate = new Date(raw.sendAt);
  if (Number.isNaN(sendAtDate.getTime())) {
    throw new Error(`Invalid "sendAt" date string: "${raw.sendAt}".`);
  }

  const warmupSecondsBefore = raw.warmupSecondsBefore ?? 60;
  if (
    typeof warmupSecondsBefore !== 'number' ||
    Number.isNaN(warmupSecondsBefore) ||
    warmupSecondsBefore < 0
  ) {
    throw new Error('Invalid "warmupSecondsBefore": must be a non-negative number.');
  }

  const delayBetweenMessagesMs = validateRange(
    raw.delayBetweenMessagesMs,
    { min: 3000, max: 7000 },
    'delayBetweenMessagesMs'
  );

  const typingDelayMs = validateRange(
    raw.typingDelayMs,
    { min: 25, max: 65 },
    'typingDelayMs'
  );

  const headless = Boolean(raw.headless ?? false);
  const browserChannel = raw.browserChannel ?? null;
  const executablePath = raw.executablePath ?? null;
  const defaultMessage = typeof raw.defaultMessage === 'string' ? raw.defaultMessage : '';

  if (!Array.isArray(raw.recipients) || raw.recipients.length === 0) {
    throw new Error('Config must include a non-empty "recipients" array.');
  }

  const recipients = [];
  raw.recipients.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`Recipient at index ${index} must be an object.`);
    }

    if (item.enabled === false) {
      return;
    }

    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) {
      throw new Error(`Recipient at index ${index} is missing a non-empty "name".`);
    }

    const threadUrl = typeof item.threadUrl === 'string' ? item.threadUrl.trim() : '';
    if (!isValidMessengerUrl(threadUrl)) {
      throw new Error(
        `Recipient "${name}" has an invalid "threadUrl": "${threadUrl}". ` +
          'Expected a direct thread link like https://www.messenger.com/t/<id> or https://www.messenger.com/e2ee/t/<id>.'
      );
    }

    const template =
      typeof item.message === 'string' && item.message.trim().length > 0
        ? item.message
        : defaultMessage;
    const message = renderMessage(template, { name });

    if (!message) {
      throw new Error(
        `Recipient "${name}" has no message and "defaultMessage" is empty.`
      );
    }

    recipients.push({ name, threadUrl, message });
  });

  if (recipients.length === 0) {
    throw new Error('No enabled recipients found in "recipients".');
  }

  return {
    sendAt: raw.sendAt,
    sendAtDate,
    warmupSecondsBefore,
    delayBetweenMessagesMs,
    typingDelayMs,
    headless,
    browserChannel,
    executablePath,
    recipients,
  };
}

/**
 * Loads and validates greetings config from disk.
 */
export function loadConfig(configPath = DEFAULT_CONFIG_PATH) {
  const resolvedPath = path.resolve(configPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(
      `Config file not found at: ${resolvedPath}\n` +
        `Copy greetings.example.json to greetings.json and fill in your recipients first:\n` +
        `  cp greetings.example.json greetings.json`
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse JSON in ${resolvedPath}: ${err.message}`);
  }

  return validateConfig(parsed);
}
