import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startJourneys } from '../scripts/journey-pool.ts';
import { zoneTasks } from '../scripts/zone-journey.ts';

const tasks = [...zoneTasks, 'B3.OP-049', 'B3.OP-051', 'B3.OP-052'];
const outcomes = startJourneys(tasks, 175000);
for (const task of tasks) {
  test(`${task} packaged native operation succeeds offline and preserves unrelated data`, { timeout: 180000 }, async () => {
    const result = await outcomes.get(task)!;
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.failed, 0);
    assert.equal(report.actual, report.expected);
  });
}
