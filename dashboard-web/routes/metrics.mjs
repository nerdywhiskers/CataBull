import { join } from 'path';
import { parseApplications } from '../lib/parsers.mjs';
import { computeMetrics, computeProgressMetrics } from '../lib/metrics.mjs';
import { spawnWithTimeout } from '../lib/spawn-timeout.mjs';

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().startsWith(value);
}

export function selectCohort(apps, { from, to }) {
  if (!from && !to) return { rows: apps, undated: 0 };
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
    throw Object.assign(new Error('Invalid analytics date range'), { statusCode: 400 });
  }
  let undated = 0;
  const rows = apps.filter(app => {
    const date = app.appliedAt || app.date;
    if (!validDate(date)) { undated++; return false; }
    return (!from || date >= from) && (!to || date <= to);
  });
  return { rows, undated };
}

export default async function (app) {
  const root = app.cataBullRoot;

  function runJsonScript(scriptName, args = []) {
    // Scripts live in the package; point them at the user's workspace via env.
    return spawnWithTimeout(join(app.packageRoot, scriptName), args, {
      cwd: root,
      timeoutMs: 300_000,
      env: { ...process.env, CATABULL_WORKSPACE_ROOT: root },
    })
      .then(result => {
        try {
          return JSON.parse(result.stdout || '{}');
        } catch {
          return { error: result.stderr.trim() || 'Failed to parse script output.' };
        }
      });
  }

  app.get('/metrics', async request => {
    const { rows: apps, undated } = selectCohort(parseApplications(root), request.query);
    return {
      undated,
      pipeline: computeMetrics(apps),
      progress: computeProgressMetrics(apps),
    };
  });

  app.get('/metrics/patterns', async () => {
    return runJsonScript('analyze-patterns.mjs');
  });

  app.get('/metrics/followup', async () => {
    return runJsonScript('followup-cadence.mjs');
  });
}
