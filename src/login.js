import fs from 'node:fs';
import readline from 'node:readline/promises';
import { DEFAULT_CONFIG_PATH, PROFILE_DIR } from './config.js';
import { launchBrowserContext } from './messenger.js';

function readBrowserOverrides() {
  if (!fs.existsSync(DEFAULT_CONFIG_PATH)) {
    return {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8'));
    return {
      browserChannel: raw.browserChannel ?? null,
      executablePath: raw.executablePath ?? null,
    };
  } catch {
    return {};
  }
}

async function main() {
  const overrides = readBrowserOverrides();

  console.log('Opening Facebook Messenger with a persistent browser profile...');
  console.log(`Profile folder: ${PROFILE_DIR}\n`);

  const context = await launchBrowserContext({
    profileDir: PROFILE_DIR,
    headless: false,
    ...overrides,
  });

  const page = context.pages()[0] || (await context.newPage());
  await page.goto('https://www.messenger.com/', { waitUntil: 'domcontentloaded' });

  console.log('Complete these steps in the opened browser window:');
  console.log('  1. Log in to your Facebook / Messenger account.');
  console.log('  2. Complete any 2FA prompt and check "Trust this browser" if offered.');
  console.log('  3. Enter your Messenger End-to-End Encryption (E2EE) PIN if prompted.');
  console.log('  4. Open one or two chats to confirm messages load normally.\n');

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  let closedByUser = false;
  context.on('close', () => {
    closedByUser = true;
    rl.close();
  });

  try {
    await rl.question('When finished, press Enter here to save your session and close the browser... ');
  } catch {
    // Ignore readline close error if user closed browser window directly
  } finally {
    rl.close();
  }

  if (!closedByUser) {
    await context.close();
  }

  console.log('\nSession saved! Next, verify your setup with: npm run dry-run');
}

main().catch((err) => {
  console.error(`\nLogin setup failed: ${err.message}`);
  process.exit(1);
});
