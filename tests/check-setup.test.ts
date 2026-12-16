import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { callerToolchainPath } from '../scripts/toolchain.ts';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));

test('the start of test:full installs the pinned tools into a clean checkout', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const command = manifest.scripts['test:full'] ?? '';
  const setup = command.slice(0, command.indexOf('npm run typecheck')).replace(/\s*&&\s*$/, '');
  assert.notEqual(setup, '', 'test:full must run setup before typecheck');
  const clean = await mkdtemp(join(tmpdir(), 'technitium-clean-'));
  try {
    await cp(root, clean, {
      recursive: true,
      filter: (source) => !/(^|\/)(node_modules|\.git|dist)$/.test(source)
    });
    await execute('sh', ['-c', setup], {
      cwd: clean,
      env: { ...process.env, PATH: callerToolchainPath() }
    });
    await access(join(clean, 'node_modules', '.bin', 'tsc'));
  } finally { await rm(clean, { recursive: true, force: true }); }
});
