import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_CONFIG_PATH,
  PROFILE_DIR,
  isValidMessengerUrl,
  loadConfig,
} from './config.js';
import { launchBrowserContext, openRecipientThread } from './messenger.js';
import { sleep } from './scheduler.js';

/**
 * Strips query strings, hashes, and trailing slashes from a resolved thread URL.
 */
export function normalizeResolvedUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const normalized = `${parsed.origin}${cleanPath}`;
  return isValidMessengerUrl(normalized) ? normalized : null;
}

function parseArgs(argv) {
  const options = {
    configPath: DEFAULT_CONFIG_PATH,
    all: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') {
      options.all = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--config' && argv[i + 1]) {
      options.configPath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--config=')) {
      options.configPath = arg.slice('--config='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}. Run with --help for usage.`);
    }
  }

  return options;
}

function printHelp() {
  console.log(`
Resolve Direct Messenger /e2ee/t/ Thread URLs

Usage:
  npm run resolve-urls                   Upgrade legacy /t/... links in greetings.json
  npm run resolve-urls -- --all          Re-check all enabled recipients (including /e2ee/t/...)
  npm run resolve-urls -- --config path  Use a custom config file

Notes:
  - Opens each chat without sending any messages.
  - Updates threadUrl in-place when Messenger redirects to a direct /e2ee/t/<id> link,
    skipping the "Continue" banner at send time for faster, more reliable delivery.
`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const resolvedConfigPath = path.resolve(options.configPath);
  const config = loadConfig(resolvedConfigPath);
  const rawConfig = JSON.parse(fs.readFileSync(resolvedConfigPath, 'utf8'));

  const targets = rawConfig.recipients
    .map((item, rawIndex) => ({ item, rawIndex }))
    .filter(({ item }) => item.enabled !== false)
    .filter(({ item }) => options.all || !String(item.threadUrl).includes('/e2ee/t/'));

  if (targets.length === 0) {
    console.log('All enabled recipients already use direct /e2ee/t/ URLs! Nothing to update.');
    return;
  }

  console.log(`Resolving direct Messenger URLs for ${targets.length} recipient(s)...`);
  console.log(`Config file: ${resolvedConfigPath}\n`);

  const abortController = new AbortController();
  const context = await launchBrowserContext({
    profileDir: PROFILE_DIR,
    headless: config.headless,
    browserChannel: config.browserChannel,
    executablePath: config.executablePath,
  });

  const handleShutdown = async () => {
    abortController.abort();
    await context.close().catch(() => {});
    process.exit(130);
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);

  let upgraded = 0;
  let unchanged = 0;
  let failed = 0;

  try {
    const page = context.pages()[0] || (await context.newPage());

    for (let i = 0; i < targets.length; i += 1) {
      const { item, rawIndex } = targets[i];
      console.log(`[${i + 1}/${targets.length}] Resolving ${item.name} (${item.threadUrl})...`);

      try {
        const { resolvedUrl } = await openRecipientThread(page, item, {
          signal: abortController.signal,
        });
        const normalized = normalizeResolvedUrl(resolvedUrl);

        if (normalized && normalized !== item.threadUrl.replace(/\/+$/, '')) {
          rawConfig.recipients[rawIndex].threadUrl = normalized;
          upgraded += 1;
          console.log(`  [UPDATED] -> ${normalized}`);
        } else {
          unchanged += 1;
          console.log(`  [OK] Kept ${item.threadUrl}`);
        }
      } catch (err) {
        failed += 1;
        console.error(`  [FAILED] ${item.name}: ${err.message}`);
      }

      if (i < targets.length - 1) {
        await sleep(1000, abortController.signal);
      }
    }
  } finally {
    await context.close().catch(() => {});
  }

  if (upgraded > 0) {
    fs.writeFileSync(resolvedConfigPath, `${JSON.stringify(rawConfig, null, 2)}\n`);
    console.log(`\nSaved ${upgraded} upgraded URL(s) to ${resolvedConfigPath}.`);
  }

  console.log('============================================================');
  console.log(`Done! Upgraded: ${upgraded} | Unchanged: ${unchanged} | Failed: ${failed}`);
  console.log('============================================================');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  main().catch((err) => {
    if (err.message === 'Aborted') return;
    console.error(`\nError: ${err.message}`);
    process.exit(1);
  });
}
