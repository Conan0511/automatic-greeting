# Automatic Greeting (Facebook Messenger Scheduler)

Schedule personalized Facebook Messenger greetings (Christmas, New Year's, birthdays, etc.) to send automatically at an exact time using **Playwright** and a local persistent browser session.

## Features

- **Exact-time scheduling** with a live countdown and early browser warmup (defaults to 60 seconds before send time).
- **Persistent login session** stored locally in `.browser-profile/` (gitignored) so you only log in and enter your 2FA / Messenger E2EE PIN once.
- **Personalized & multi-line messages** supporting `{name}`, `{firstName}`, casual stretched `{hypeName}` (e.g. `Rowy` → `Rowyyyyyyy`, or `{hypeName:4}`), emojis, and `\n` (`Shift+Enter`).
- **Standard & E2EE thread support** (`messenger.com/t/...`, `messenger.com/e2ee/t/...`, `facebook.com/messages/t/...`), plus `npm run resolve-urls` to upgrade `/t/...` links to direct `/e2ee/t/...` links before midnight.
- **Safe dry-run & one-command retry**: verify every chat with `npm run dry-run`, and if any recipient fails during a live run, retry *only* the failed ones with `npm run retry-failed`.
- **Human-like pacing & run logs**: randomized typing speed, configurable delays between recipients, JSON run reports, and failure screenshots saved to `logs/` (gitignored).

---

## Quick Start

### 1. Install dependencies & Chromium

```bash
npm run setup
```

*(If you already have Chrome or Microsoft Edge installed and prefer using it instead of downloading Chromium, you can set `"browserChannel": "chrome"` or `"browserChannel": "msedge"` in `greetings.json` and just run `npm install`.)*

### 2. Log in to Messenger once

```bash
npm run login
```

In the browser window that opens:
1. Log in to Facebook / Messenger.
2. Complete any 2FA check.
3. Enter your **End-to-End Encryption (E2EE) PIN** if Messenger asks to restore chat history.
4. Open a chat to confirm messages load normally, then press **Enter** in your terminal to save the session.

### 3. Configure your recipients

Copy the example config to `greetings.json` (`greetings.json` is gitignored so your friends' links and messages stay private):

```bash
cp greetings.example.json greetings.json
```

Edit `greetings.json`:
- **`sendAt`**: Exact ISO-8601 timestamp with timezone offset (e.g., `"2026-12-25T00:00:00+08:00"`).
- **`recipients`**: Add each person's `name`, direct `threadUrl`, and optional custom `message` (omit `message` to use `defaultMessage`).

**How to get a friend's `threadUrl`:**
Open [messenger.com](https://www.messenger.com/) in your browser, click on the friend's chat, and copy the URL from the address bar — it will look like:
- `https://www.messenger.com/t/100001234567890`
- `https://www.messenger.com/e2ee/t/7890123456789012`

### 4. Upgrade links & test before midnight

Optional (recommended): convert `/t/<username>` links in `greetings.json` to direct `/e2ee/t/<id>` links so Messenger skips the E2EE `"Continue"` button at midnight:

```bash
npm run resolve-urls
```

Then verify your login and every recipient's chat composer without sending any messages:

```bash
npm run dry-run
```

*(Optional: to do a real live test, temporarily set `"enabled": false` on everyone except your own self-chat thread, then run `npm run send-now`.)*

### 5. Arm the scheduler!

```bash
npm start
```

Leave your terminal running and **keep your computer awake** until after the scheduled time:
- **Linux**: `systemd-inhibit --what=idle:sleep npm start`
- **macOS**: `caffeinate -i npm start`
- **Windows**: Set Power & Sleep settings to "Never" while plugged in.

---

## Commands

| Command | Description |
| --- | --- |
| `npm run setup` | Install npm packages and Playwright's Chromium browser |
| `npm run login` | Open Messenger to sign in and save your persistent session |
| `npm run resolve-urls` | Upgrade `/t/...` links in `greetings.json` to direct `/e2ee/t/...` links |
| `npm run dry-run` | Verify login and check every recipient thread without sending |
| `npm start` | Wait until `sendAt`, warm up early, and send all greetings |
| `npm run send-now` | Send all enabled greetings immediately (5-second cancel window) |
| `npm run retry-failed` | Retry ONLY recipients that failed in the latest live run log |
| `npm test` | Run unit tests for config, URL validation, retry, and scheduler utilities |

## Privacy & Safety Notes

- `.browser-profile/`, `greetings.json`, and `logs/` are listed in `.gitignore` so your session cookies and personal recipient list are never committed.
- Avoid messaging dozens of strangers rapidly—stick to your real contacts with natural delays (`3000–7000ms` default) and personalized messages.
