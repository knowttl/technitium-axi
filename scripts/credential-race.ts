import assert from 'node:assert/strict';
import type { Run } from './journey-types.ts';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const source = join(import.meta.dirname, '../tests/fixtures/credential-race.c');

export async function credentialRace(directory: string, run: Run, env: NodeJS.ProcessEnv) {
  const library = join(directory, 'credential-race.so');
  const errors = join(directory, 'credential-race.errors');
  const built = await run('cc', ['-shared', '-fPIC', '-o', library, source, '-ldl'], { env });
  assert.equal(built.code, 0, built.stderr);
  const root = await mkdtemp('/tmp/axi-race-');
  const socket = join(root, 'race.sock');
  return {
    socket,
    environment: (boundary: string) => ({
      LD_PRELOAD: library, CREDENTIAL_RACE_SOCKET: socket, CREDENTIAL_RACE_BOUNDARY: boundary, CREDENTIAL_RACE_ERRORS: errors,
    }),
    async explain<T>(work: Promise<T>): Promise<T> {
      try {
        return await work;
      } catch (error) {
        const reason = await readFile(errors, 'utf8').catch(() => '');
        throw reason ? new Error(reason.trim(), { cause: error }) : error;
      }
    },
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  };
}
