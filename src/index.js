import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG_PATH, LOGS_DIR, PROFILE_DIR, loadConfig } from './config.js';
import {
  assertMessengerReady,
  launchBrowserContext,
  sendGreetingToRecipient,
} from './messenger.js';
import { findLatestRunLog, loadFailedRecipientsFromLog } from './retry.js';
import { formatDuration, randomInt, sleep, waitUntil } from './scheduler.js';

function parseArgs(argv) {
  const options = {
    dryRun: false,
    sendNow: false,
    retryFailed: false,
    retryLogPath: null,
    help: false,
    configPath: DEFAULT_CONFIG_PATH,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--now') {
      options.sendNow = true;
    } else if (arg === '--retry-failed') {
      options.retryFailed = true;
      if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        options.retryLogPath = argv[i + 1];
        i += 1;
      }
    } else if (arg.startsWith('--retry-failed=')) {
      options.retryFailed = true;
      options.retryLogPath = arg.slice('--retry-failed='.length) || null;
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
Automatic Messenger Greeting Scheduler

Usage:
  npm run login                  Sign in once to Messenger and save browser session
  npm run resolve-urls           Upgrade /t/... links in greetings.json to direct /e2ee/t/... links
  npm run dry-run                Verify login & all recipient threads without sending
  npm start                      Wait until sendAt in greetings.json and send greetings
  npm run send-now               Send immediately (with a 5-second cancel window)
  npm run retry-failed           Retry ONLY recipients that failed in the latest live run

Flags:
  --dry-run                      Open each thread and confirm composer without sending
  --now                          Skip waiting for sendAt and send immediately
  --retry-failed [logPath]       Retry failed recipients from the latest (or given) run log
  --config <path>                Use a custom config file (default: ./greetings.json)
  -h, --help                     Show this help message
`);
}

function writeRunReport(mode, config, results) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(LOGS_DIR, `run-${mode}-${stamp}.json`);
  const payload = {
    mode,
    scheduledFor: config.sendAt,
    completedAt: new Date().toISOString(),
    summary: {
      total: results.length,
      succeeded: results.filter((r) => r.status === 'sent' || r.status === 'dry-run-ok').length,
      failed: results.filter((r) => r.status === 'failed').length,
    },
    results,
  };
  fs.writeFileSync(reportPath, JSON.stringify(payload, null, 2));
  return reportPath;
}

function printSummaryHeader(config, mode) {
  console.log('============================================================');
  console.log(`Automatic Messenger Greeting (${mode.toUpperCase()})`);
  console.log('============================================================');
  console.log(`Target send time : ${config.sendAt} (${config.sendAtDate.toLocaleString()})`);
  console.log(`Warmup window    : ${config.warmupSecondsBefore}s before send time`);
  console.log(
    `Delay / message  : ${config.delayBetweenMessagesMs.min}-${config.delayBetweenMessagesMs.max}ms`
  );
  console.log(`Recipients (${config.recipients.length}):`);
  config.recipients.forEach((r, idx) => {
    const preview = r.message.replace(/\n/g, ' \\n ');
    console.log(`  ${idx + 1}. ${r.name} -> ${r.threadUrl}`);
    console.log(`     "${preview}"`);
  });
  console.log('============================================================\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const config = loadConfig(options.configPath);

  if (options.retryFailed) {
    const logPath = options.retryLogPath || findLatestRunLog(LOGS_DIR);
    if (!logPath) {
      throw new Error(
        `No live run logs found in ${LOGS_DIR}. Run a scheduled or --now send first, or pass --retry-failed <logPath>.`
      );
    }

    const { failedRecipients, sentInLog, totalInLog } = loadFailedRecipientsFromLog(
      logPath,
      config.recipients
    );

    console.log(`Loaded run log: ${logPath}`);
    console.log(
      `Previous run summary: ${sentInLog}/${totalInLog} already sent, ${failedRecipients.length} failed.\n`
    );

    if (failedRecipients.length === 0) {
      console.log('No failed recipients found in that run log — everyone was already sent!');
      return;
    }

    config.recipients = failedRecipients;
  }

  const mode = options.dryRun
    ? 'dry-run'
    : options.retryFailed
      ? 'retry'
      : options.sendNow
        ? 'now'
        : 'scheduled';
  printSummaryHeader(config, mode);

  const abortController = new AbortController();
  let context = null;

  const handleShutdown = async (signalName) => {
    console.log(`\nReceived ${signalName}. Shutting down cleanly...`);
    abortController.abort();
    if (context) {
      await context.close().catch(() => {});
    }
    process.exit(130);
  };

  process.on('SIGINT', () => handleShutdown('SIGINT'));
  process.on('SIGTERM', () => handleShutdown('SIGTERM'));

  if (mode === 'scheduled') {
    const msUntilSend = config.sendAtDate.getTime() - Date.now();
    if (msUntilSend < -5000) {
      throw new Error(
        `Scheduled time "${config.sendAt}" is already in the past.\n` +
          `Update "sendAt" in greetings.json or run "npm run send-now" to send immediately.`
      );
    }

    const warmupDate = new Date(
      config.sendAtDate.getTime() - config.warmupSecondsBefore * 1000
    );

    if (warmupDate.getTime() > Date.now()) {
      console.log(
        `Scheduler armed! Keep your computer awake until after ${config.sendAtDate.toLocaleTimeString()}.`
      );
      await waitUntil(warmupDate, {
        label: 'Waiting for browser warmup',
        signal: abortController.signal,
      });
    }
  } else if (mode === 'now' || mode === 'retry') {
    console.log(
      `Sending ${mode === 'retry' ? 'retry' : 'live'} messages in 5 seconds (press Ctrl+C to cancel)...`
    );
    for (let s = 5; s > 0; s -= 1) {
      process.stdout.write(`  ${s}...\n`);
      await sleep(1000, abortController.signal);
    }
  }

  console.log('\nLaunching browser with saved Messenger session...');
  context = await launchBrowserContext({
    profileDir: PROFILE_DIR,
    headless: config.headless,
    browserChannel: config.browserChannel,
    executablePath: config.executablePath,
  });

  try {
    const page = context.pages()[0] || (await context.newPage());

    if (mode === 'scheduled') {
      console.log('Warming up Messenger session...');
      await page.goto('https://www.messenger.com/', {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });
      await sleep(2000, abortController.signal);
      await assertMessengerReady(page);
      console.log('Messenger session verified! Standing by for exact send time...\n');

      await waitUntil(config.sendAtDate, {
        label: 'Countdown to send',
        signal: abortController.signal,
      });
    }

    const results = [];
    const total = config.recipients.length;

    for (let i = 0; i < total; i += 1) {
      const recipient = config.recipients[i];
      console.log(
        `[${i + 1}/${total}] ${options.dryRun ? 'Checking' : 'Sending to'} ${recipient.name}...`
      );

      const result = await sendGreetingToRecipient(page, recipient, {
        dryRun: options.dryRun,
        typingDelayMs: config.typingDelayMs,
        signal: abortController.signal,
      });

      results.push(result);

      if (result.status === 'sent') {
        console.log(`  [OK] Sent to ${recipient.name} at ${new Date(result.sentAt).toLocaleTimeString()}`);
      } else if (result.status === 'dry-run-ok') {
        console.log(`  [OK] Thread & composer verified for ${recipient.name} (not sent)`);
      } else {
        console.error(`  [FAILED] ${recipient.name}: ${result.error}`);
        if (result.screenshot) {
          console.error(`           Screenshot saved: ${result.screenshot}`);
        }
      }

      if (i < total - 1) {
        const pauseMs = options.dryRun
          ? 1000
          : randomInt(config.delayBetweenMessagesMs.min, config.delayBetweenMessagesMs.max);
        console.log(`  Waiting ${formatDuration(pauseMs)} before next recipient...`);
        await sleep(pauseMs, abortController.signal);
      }
    }

    const reportPath = writeRunReport(mode, config, results);
    const succeeded = results.filter(
      (r) => r.status === 'sent' || r.status === 'dry-run-ok'
    ).length;
    const failed = results.length - succeeded;

    console.log('\n============================================================');
    console.log(`Finished! Succeeded: ${succeeded}/${results.length} | Failed: ${failed}`);
    console.log(`Run log saved to: ${reportPath}`);
    console.log('============================================================');

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch((err) => {
  if (err.message === 'Aborted') {
    return;
  }
  console.error(`\nError: ${err.message}`);
  process.exit(1);
});
