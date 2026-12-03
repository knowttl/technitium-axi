import { availableParallelism } from 'node:os';

export function limiter(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let free = limit;
  const waiting: (() => void)[] = [];
  const release = (): void => {
    const next = waiting.shift();
    if (next) next();
    else free++;
  };
  return async work => {
    if (free > 0) free--;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      return await work();
    } finally {
      release();
    }
  };
}

export function weightedLimiter(capacity: number): <T>(weight: number, work: () => Promise<T>) => Promise<T> {
  let free = capacity;
  const waiting: { need: number; wake: () => void }[] = [];
  const pump = (): void => {
    for (let i = 0; i < waiting.length && free > 0;) {
      if (free >= waiting[i]!.need) {
        const next = waiting.splice(i, 1)[0]!;
        free -= next.need;
        next.wake();
      } else {
        i++;
      }
    }
  };
  return async (weight, work) => {
    const need = Math.max(1, Math.min(weight, capacity));
    if (free >= need) free -= need;
    else await new Promise<void>(wake => waiting.push({ need, wake }));
    try {
      return await work();
    } finally {
      free += need;
      pump();
    }
  };
}

export function innerConcurrency(defaultCap = 4): number {
  const cap = Math.min(defaultCap, availableParallelism());
  const raw = Number(process.env.TECHNITIUM_AXI_INNER_CONCURRENCY);
  return Number.isInteger(raw) && raw >= 1 ? Math.min(raw, cap) : cap;
}

export async function runWorkers(count: number, work: (worker: number, aborted: () => boolean) => Promise<void>): Promise<void> {
  let failed = false;
  const settled = await Promise.allSettled(Array.from({ length: count }, async (_, worker) => {
    try {
      await work(worker, () => failed);
    } catch (error) {
      failed = true;
      throw error;
    }
  }));
  const rejection = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (rejection) throw rejection.reason;
}
