import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startJourneys } from '../scripts/journey-pool.ts';
import { appsRestoreTasks } from '../scripts/apps-restore-journey.ts';

const outcomes = startJourneys(appsRestoreTasks, 175000);
for (const task of appsRestoreTasks) {
  test(`${task} packaged native behavior and failure handling`, { timeout: 180000 }, async () => {
    const result = await outcomes.get(task)!;
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}
