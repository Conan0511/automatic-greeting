/**
 * Returns a random integer between min and max (inclusive).
 */
export function randomInt(min, max) {
  const low = Math.ceil(min);
  const high = Math.floor(max);
  return Math.floor(Math.random() * (high - low + 1)) + low;
}

/**
 * Formats a duration in milliseconds as a concise human-readable countdown.
 */
export function formatDuration(ms) {
  const clamped = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

/**
 * Promise-based sleep that cancels immediately if the AbortSignal fires.
 */
export function sleep(ms, signal) {
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Waits accurately until targetDate using short chunks so wall-clock shifts
 * and long Node.js timer limits never cause drift.
 */
export async function waitUntil(targetDate, { label = 'Waiting', signal } = {}) {
  const targetMs = targetDate.getTime();
  const isTTY = Boolean(process.stdout.isTTY);
  let lastLoggedMinute = -1;

  while (true) {
    const remaining = targetMs - Date.now();
    if (remaining <= 0) {
      if (isTTY) {
        process.stdout.write(`\r${label}: 0s (ready!)${' '.repeat(20)}\n`);
      }
      return;
    }

    if (isTTY) {
      process.stdout.write(
        `\r${label}: ${formatDuration(remaining)} remaining...${' '.repeat(10)}`
      );
    } else {
      const remainingMinutes = Math.ceil(remaining / 60000);
      if (remainingMinutes !== lastLoggedMinute) {
        lastLoggedMinute = remainingMinutes;
        console.log(`${label}: ${formatDuration(remaining)} remaining...`);
      }
    }

    const chunkMs = remaining > 5000 ? 1000 : Math.min(remaining, 250);
    await sleep(chunkMs, signal);
  }
}
