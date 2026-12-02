import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { limiter } from './limit.ts';

export interface JourneyOutcome { task: string; status: number | null; stdout: string; stderr: string }

const journey = fileURLToPath(new URL('./journey.ts', import.meta.url));
export const journeyConcurrency = Math.min(8, availableParallelism());
const active = new Set<ChildProcess>();
let cancelled = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  cancelled = true;
  for (const child of active) child.kill(signal);
});

const execute = (task: string, timeout: number | undefined): Promise<JourneyOutcome> => new Promise(resolve => {
  if (cancelled) return resolve({ task, status: null, stdout: '', stderr: 'journey cancelled before start\n' });
  const child = spawn(process.execPath, [journey, '--task', task, '--paths', 'native', '--offline'],
    { stdio: ['ignore', 'pipe', 'pipe'], ...(timeout === undefined ? {} : { timeout }) });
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

export function startJourneys(tasks: string[], timeout?: number): Map<string, Promise<JourneyOutcome>> {
  const limit = limiter(journeyConcurrency);
  return new Map(tasks.map(task => [task, limit(() => execute(task, timeout))]));
}
