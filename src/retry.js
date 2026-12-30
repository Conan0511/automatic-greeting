import fs from 'node:fs';
import path from 'node:path';
import { LOGS_DIR } from './config.js';

const LIVE_RUN_LOG_PATTERN = /^run-(?:scheduled|now|retry)-(.+)\.json$/;

/**
 * Finds the most recent non-dry-run JSON report inside logsDir.
 */
export function findLatestRunLog(logsDir = LOGS_DIR) {
  if (!fs.existsSync(logsDir)) {
    return null;
  }

  const files = fs
    .readdirSync(logsDir)
    .map((file) => {
      const match = file.match(LIVE_RUN_LOG_PATTERN);
      if (!match) return null;
      const fullPath = path.join(logsDir, file);
      const stat = fs.statSync(fullPath);
      return { file, timestampKey: match[1], fullPath, mtimeMs: stat.mtimeMs };
    })
    .filter(Boolean)
    .sort((a, b) => b.timestampKey.localeCompare(a.timestampKey) || b.mtimeMs - a.mtimeMs);

  return files[0]?.fullPath ?? null;
}

/**
 * Loads only recipients with status === "failed" from a run report so already
 * sent recipients are never messaged twice.
 */
export function loadFailedRecipientsFromLog(logPath, configRecipients = []) {
  const resolvedPath = path.resolve(logPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Run log not found at: ${resolvedPath}`);
  }

  let report;
  try {
    report = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse run log JSON at ${resolvedPath}: ${err.message}`);
  }

  if (!Array.isArray(report.results)) {
    throw new Error(`Invalid run log format in ${resolvedPath}: missing "results" array.`);
  }

  const byName = new Map(configRecipients.map((r) => [r.name, r]));
  const sentCount = report.results.filter((r) => r.status === 'sent').length;

  const failedRecipients = report.results
    .filter((r) => r.status === 'failed')
    .map((entry) => {
      const configMatch = byName.get(entry.name);
      return {
        name: entry.name,
        threadUrl: configMatch?.threadUrl || entry.threadUrl,
        message: entry.message || configMatch?.message || '',
      };
    })
    .filter((r) => r.threadUrl && r.message);

  return {
    logPath: resolvedPath,
    totalInLog: report.results.length,
    sentInLog: sentCount,
    failedRecipients,
  };
}
