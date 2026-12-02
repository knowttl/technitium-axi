import { journeyConcurrency, startJourneys } from './journey-pool.ts';

const tasks = process.argv.slice(2);
if (!tasks.length || new Set(tasks).size !== tasks.length) {
  console.error('usage: node scripts/run-journeys.ts <task> [<task>...] (unique tasks)');
  process.exit(2);
}
console.error(`journeys: running ${tasks.length} tasks, ${journeyConcurrency} at a time`);
const outcomes = startJourneys(tasks);
const failed: string[] = [];
for (const task of tasks) {
  const { status, stdout, stderr } = await outcomes.get(task)!;
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  if (status !== 0) failed.push(task);
}
if (failed.length) {
  console.error(`journeys: failed: ${failed.join(' ')}`);
  process.exitCode = 1;
}
