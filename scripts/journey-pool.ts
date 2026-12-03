import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { weightedLimiter } from './limit.ts';

export interface JourneyOutcome { task: string; status: number | null; stdout: string; stderr: string }

const journey = fileURLToPath(new URL('./journey.ts', import.meta.url));
export const journeyConcurrency = Math.min(8, availableParallelism());
const active = new Set<ChildProcess>();
let cancelled = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  cancelled = true;
  for (const child of active) child.kill(signal);
});

const execute = (task: string, timeout: number | undefined, inner: number): Promise<JourneyOutcome> => new Promise(resolve => {
  if (cancelled) return resolve({ task, status: null, stdout: '', stderr: 'journey cancelled before start\n' });
  const child = spawn(process.execPath, [journey, '--task', task, '--paths', 'native', '--offline'],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TECHNITIUM_AXI_INNER_CONCURRENCY: String(inner) },
      ...(timeout === undefined ? {} : { timeout }) });
  active.add(child);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.once('error', error => { stderr += `${error.message}\n`; });
  child.once('close', status => {
    active.delete(child);
    resolve({ task, status, stdout, stderr });
  });
});

const heavyTasks = ['B6.01', 'B4.01', 'B4.OP-080', 'B3.OP-032', 'B3.02', 'B3.OP-049', 'B3.OP-051', 'B3.OP-052', 'B2.01', 'B2.05', 'B5.03', 'B4.dhcp', 'B5.admin-accounts', 'B3.dnssec', 'B3.OP-022', 'B3.OP-023'];
const taskWeight = (task: string, capacity: number): number => {
  if (task === 'B6.01') return Math.min(4, capacity);
  if (['B4.01', 'B4.OP-080', 'B3.OP-032', 'B3.02', 'B3.OP-049', 'B3.OP-051', 'B3.OP-052', 'B1.01', 'B1.02'].includes(task)) return Math.min(2, capacity);
  return 1;
};

export function startJourneys(tasks: string[], timeout?: number): Map<string, Promise<JourneyOutcome>> {
  const limit = weightedLimiter(journeyConcurrency);
  const scheduled = [...tasks].sort((a, b) => {
    const ai = heavyTasks.indexOf(a);
    const bi = heavyTasks.indexOf(b);
    return (ai === -1 ? heavyTasks.length : ai) - (bi === -1 ? heavyTasks.length : bi);
  });
  const byTask = new Map(scheduled.map(task => {
    const weight = taskWeight(task, journeyConcurrency);
    return [task, limit(weight, () => execute(task, timeout, weight))];
  }));
  return new Map(tasks.map(task => [task, byTask.get(task)!]));
}
