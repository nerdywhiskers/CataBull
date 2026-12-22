import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseApplications } from '../dashboard-web/lib/parsers.mjs';
import * as metrics from '../dashboard-web/routes/metrics.mjs';
import * as view from '../dashboard-web/public/js/views/journey-chart.mjs';

const apps = [{ appliedAt: '2026-01-31', date: '2025-12-01' }, { date: '2026-02-01' }, {}, { date: '2026-02-30' }];
assert.deepEqual(metrics.selectCohort(apps, {}), { rows: apps, undated: 0 });
assert.deepEqual(metrics.selectCohort(apps, { from: '2026-01-31', to: '2026-02-01' }), { rows: apps.slice(0, 2), undated: 2 });
assert.throws(() => metrics.selectCohort(apps, { from: 'not-a-date' }));
assert.throws(() => metrics.selectCohort(apps, { from: '2026-03-01', to: '2026-02-28' }));
const sample = { applied: 8, interviewed: 4, offered: 1, rejected: 2, open: 1, other: 0,
  rejectedWithoutInterview: 3, offeredWithoutInterview: 0, remaining: 1 };
const chart = view.diagram(sample);
assert.match(chart, /flowchart LR/);
assert.match(chart, /25%.*1 offer/);
assert.match(chart, /50%.*2 rejected/);
assert.match(chart, /3 rejected/);
assert.match(view.diagram(sample, true), /flowchart TB/);
assert.doesNotMatch(view.diagram({ applied: 0, interviewed: 'evil' }), /evil|NaN|Infinity|undefined/);
assert.match(view.journeyCard(sample), /<table/);
const root = mkdtempSync(join(tmpdir(), 'journey-'));
try {
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data/applications.md'), ['One','Two','Three','Three'].map(name =>
    `| 1 | 2026-01-01 | ${name} | Dev | 4 | Rejected | | | | |`).join('\n'));
  writeFileSync(join(root, 'data/application-events.tsv'),
    '1\t2026-01-02\tOne\tDev\tinterview\t\n1\t2026-01-02\tThree\tDev\tinterview\t\n');
  const records = parseApplications(root);
  assert.equal(records.length, 4);
  assert.deepEqual(records.filter(a => a.eventTimeline?.length).map(a => a.company), ['One']);
} finally { rmSync(root, { recursive: true, force: true }); }
console.log('Journey chart and cohort checks passed');
